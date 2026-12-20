import { DeviceTypeId, ServerNode, VendorId } from "@matter/main";
import { PowerSourceServer } from "@matter/main/behaviors";
import { ModeBase, OperationalState, PowerSource, RvcCleanMode, RvcOperationalState, RvcRunMode, ServiceArea } from "@matter/main/clusters";
import { RoboticVacuumCleanerDevice } from "@matter/main/devices";
import { ServiceAreaServer } from "@matter/main/behaviors/service-area";
import {
    buildAreas,
    getBatteryAttributes,
    getCleanModeIndex,
    getModeCommand,
    getOperationalState,
    getRunMode,
    groupSelectedAreas,
    MatterOperationalState,
    MatterRunMode,
    VACUUM_MODES,
} from "./roborock.js";
import {
    RoborockCleanModeServer,
    RoborockOperationalStateServer,
    RoborockRunModeServer,
} from "./rvc-behaviors.js";
import { RoborockCloudClient } from "./roborock-cloud.js";

const DEFAULT_OPERATIONAL_STATES = [
    RvcOperationalState.OperationalState.Stopped,
    RvcOperationalState.OperationalState.Running,
    RvcOperationalState.OperationalState.Paused,
    RvcOperationalState.OperationalState.Error,
    RvcOperationalState.OperationalState.SeekingCharger,
    RvcOperationalState.OperationalState.EmptyingDustBin,
    RvcOperationalState.OperationalState.CleaningMop,
    RvcOperationalState.OperationalState.UpdatingMaps,
    RvcOperationalState.OperationalState.Charging,
    RvcOperationalState.OperationalState.Docked,
];
const RoborockServiceAreaServer = ServiceAreaServer.withFeatures(
    ServiceArea.Feature.Maps,
    ServiceArea.Feature.ProgressReporting,
);

function matterSetupValues(config) {
    const passcode = Number(config.passcode);
    const discriminator = Number(config.discriminator);
    return {
        passcode: Number.isInteger(passcode) && passcode >= 1_000_000 && passcode <= 99_999_998
            ? passcode
            : -1,
        discriminator: Number.isInteger(discriminator) && discriminator >= 0 && discriminator <= 4095
            ? discriminator
            : -1,
    };
}

function operationalError(status) {
    const errorCode = Number(status?.error_code);
    return Number.isFinite(errorCode) && errorCode !== 0
        ? OperationalState.ErrorState.UnableToCompleteOperation
        : OperationalState.ErrorState.NoError;
}

function matterModes() {
    return VACUUM_MODES.map((mode, index) => ({
        label: mode.label,
        mode: index,
        modeTags: mode.tags.map(value => ({ value })),
    }));
}

export class RoborockMatterBridge {
    constructor(adapter) {
        this.adapter = adapter;
        this.node = undefined;
        this.endpoint = undefined;
        this.deviceRoot = "";
        this.status = {};
        this.areas = [];
        this.maps = [];
        this.stopped = false;
        this.statusPrefix = "";
        this.cloudClient = null;
        this.cloudDevice = null;
        this.statusPollTimer = null;
    }

    get config() {
        const config = this.adapter.config || {};
        return { ...config, ...(config.roborock || {}), ...(config.matter || {}) };
    }

    getMatterPairingCode() {
        return this.node?.state?.commissioning?.pairingCodes?.qrPairingCode || "";
    }

    getMatterManualPairingCode() {
        return this.node?.state?.commissioning?.pairingCodes?.manualPairingCode || "";
    }

    getMatterConnectionStatus() {
        if (!this.node) {
            return "Matter bridge is not running.";
        }

        const sessions = Object.values(this.node.state?.sessions?.sessions || {})
            .filter(session => session.fabric);
        if (!sessions.length) {
            return "No Matter controller connected.";
        }
        return `Connected Matter controller(s): ${sessions.length}.`;
    }

    async start() {
        if (String(this.config.loginMethod || "cloud") === "cloud") {
            await this.startDirect();
            return;
        }
        const sourceInstance = String(this.config.sourceInstance || "roborock.0").trim();
        const deviceId = String(this.config.deviceId || "").trim();
        if (!/^[\w-]+\.\d+$/.test(sourceInstance) || !/^[\w-]+$/.test(deviceId)) {
            this.adapter.log.error("Configure a Roborock adapter instance (for example roborock.0) and a device DUID.");
            return;
        }

        this.deviceRoot = `${sourceInstance}.Devices.${deviceId}`;
        this.statusPrefix = `${this.deviceRoot}.deviceStatus.`;
        this.status = await this.readStatus();
        await this.loadAreas();
        await this.adapter.subscribeForeignStatesAsync(`${this.statusPrefix}*`);

        try {
            await this.createMatterNode(deviceId);
            await this.updateMatterState(this.status);
            await this.node.start();
            this.adapter.log.info(
                `Matter vacuum "${this.deviceName(deviceId)}" is ready on port ${Number(this.config.matterPort) || 5540}. Pair it with Apple Home using the setup code printed by matter.js.`,
            );
        } catch (error) {
            this.adapter.log.error(`Could not start the Matter bridge: ${error?.stack || error}`);
            await this.node?.close().catch(() => undefined);
            this.node = undefined;
        }
    }

    async startDirect() {
        const deviceId = String(this.config.selectedDeviceId || this.config.deviceId || "").trim();
        if (!/^[\w-]+$/.test(deviceId)) {
            this.adapter.log.error("Select a Roborock device in the adapter settings.");
            return;
        }
        try {
            this.cloudClient = new RoborockCloudClient(this.config, this.adapter);
            const devices = await this.cloudClient.login();
            await this.cloudClient.persistSession();
            this.cloudDevice = devices.find(device => device.duid === deviceId);
            if (!this.cloudDevice) {
                throw new Error(`Roborock device ${deviceId} was not found in the account.`);
            }
            this.status = { name: this.cloudDevice.name };
            this.areas = (this.cloudClient.homeData?.rooms || []).map(room => ({
                areaId: Number(room.id),
                mapId: 0,
                name: room.name || `Room ${room.id}`,
                objectId: "",
                segmentId: Number(room.id),
            }));
            this.maps = [{ mapId: 0, name: "Map" }];
            await this.cloudClient.connectMqtt(async (duid, status) => {
                if (duid !== deviceId) {
                    return;
                }
                this.status = { ...this.status, ...status };
                await this.updateMatterState(this.status);
            });
            await this.createMatterNode(deviceId);
            await this.updateMatterState(this.status);
            await this.node.start();
            await this.pollDirectStatus();
            this.statusPollTimer = setInterval(() => void this.pollDirectStatus(), 15_000);
            this.adapter.log.info(
                `Direct Roborock login ready for "${this.deviceName(deviceId)}". Pair it with Apple Home using the setup code printed by matter.js.`,
            );
        } catch (error) {
            this.adapter.log.error(`Could not start direct Roborock authentication: ${error?.stack || error}`);
            await this.cloudClient?.stop().catch(() => undefined);
            await this.node?.close().catch(() => undefined);
            this.node = undefined;
        }
    }

    async pollDirectStatus() {
        if (!this.cloudClient || !this.cloudDevice) {
            return;
        }
        try {
            await this.cloudClient.sendRequest(this.cloudDevice, "get_status", []);
        } catch (error) {
            this.adapter.log.warn(`Could not poll Roborock status: ${error}`);
        }
    }

    deviceName(deviceId) {
        return String(this.config.deviceName || this.status.name || `Roborock ${deviceId}`).trim();
    }

    async readStatus() {
        const keys = [
            "state",
            "error_code",
            "battery",
            "charge_status",
            "fan_power",
            "water_box_mode",
            "map_status",
            "clean_percent",
            "cleaning_info",
        ];
        const result = {};
        for (const key of keys) {
            const state = await this.adapter.getForeignStateAsync(`${this.statusPrefix}${key}`);
            if (state && state.val !== null && state.val !== undefined) {
                result[key] = state.val;
            }
        }
        const device = await this.adapter.getForeignObjectAsync(this.deviceRoot);
        result.name = device?.common?.name;
        return result;
    }

    async loadAreas() {
        try {
            const floors = await this.adapter.getForeignObjectsAsync(`${this.deviceRoot}.floors.*`, "folder");
            const floorObjects = await this.adapter.getForeignObjectsAsync(`${this.deviceRoot}.floors.*.*`, "state");
            const result = buildAreas(floorObjects, floors);
            this.areas = result.areas;
            this.maps = result.maps;
        } catch (error) {
            this.adapter.log.warn(`Roborock room maps are unavailable; room selection will be hidden: ${error}`);
            this.areas = [];
            this.maps = [];
        }
    }

    async createMatterNode(deviceId) {
        const setup = matterSetupValues(this.config);
        const name = this.deviceName(deviceId);
        const nodeId = `roborock-${deviceId.replace(/[^\w-]/g, "-")}`.slice(0, 32);
        const deviceType = RoboticVacuumCleanerDevice.deviceType;
        this.node = await ServerNode.create({
            id: nodeId,
            network: {
                port: Number(this.config.matterPort) || 5540,
                ble: false,
            },
            commissioning: setup,
            productDescription: {
                name,
                deviceType: DeviceTypeId(deviceType),
            },
            basicInformation: {
                vendorName: "Roborock",
                vendorId: VendorId(0xfff1),
                productName: "Roborock Robot Vacuum",
                productLabel: "Robot Vacuum",
                productId: 0x8001,
                nodeLabel: name,
                serialNumber: deviceId.slice(0, 32),
                uniqueId: nodeId.replace(/-/g, ""),
                hardwareVersion: 1,
                hardwareVersionString: "1",
                softwareVersion: 1,
                softwareVersionString: "0.3.4",
                reachable: true,
            },
        });

        const endpointType = RoboticVacuumCleanerDevice.with(
            RoborockOperationalStateServer,
            RoborockRunModeServer,
            RoborockCleanModeServer,
            ...(this.areas.length ? [RoborockServiceAreaServer] : []),
            PowerSourceServer.withFeatures(PowerSource.Feature.Battery, PowerSource.Feature.Rechargeable),
        );
        const supportedAreas = this.areas.map(area => ({
            areaId: area.areaId,
            mapId: area.mapId,
            areaInfo: {
                locationInfo: {
                    locationName: area.name,
                    floorNumber: area.mapId,
                    areaType: null,
                },
                landmarkInfo: null,
            },
        }));
        const progress = supportedAreas.map(area => ({
            areaId: area.areaId,
            status: ServiceArea.OperationalStatus.Pending,
            totalOperationalTime: null,
            estimatedTime: null,
        }));

        this.endpoint = await this.node.add(endpointType, {
            id: "roborock-vacuum",
            rvcOperationalState: {
                operationalStateList: DEFAULT_OPERATIONAL_STATES.map(operationalStateId => ({ operationalStateId })),
                operationalState: getOperationalState(this.status),
                operationalError: { errorStateId: operationalError(this.status) },
            },
            rvcRunMode: {
                supportedModes: [
                    {
                        label: "Idle",
                        mode: MatterRunMode.IDLE,
                        modeTags: [{ value: RvcRunMode.ModeTag.Idle }],
                    },
                    {
                        label: "Cleaning",
                        mode: MatterRunMode.CLEANING,
                        modeTags: [{ value: RvcRunMode.ModeTag.Cleaning }],
                    },
                ],
                currentMode: getRunMode(this.status),
            },
            rvcCleanMode: {
                supportedModes: matterModes(),
                currentMode: getCleanModeIndex(this.status),
            },
            ...(this.areas.length
                ? {
                      serviceArea: {
                          supportedAreas,
                          supportedMaps: this.maps,
                          selectedAreas: [],
                          currentArea: null,
                          progress,
                      },
                  }
                : {}),
            powerSource: getBatteryAttributes(this.status),
        });

        this.endpoint.eventsOf(RoborockOperationalStateServer).pauseTriggered.on(() => this.sendCommand("app_pause"));
        this.endpoint.eventsOf(RoborockOperationalStateServer).resumeTriggered.on(() => this.resumeCleaning());
        this.endpoint.eventsOf(RoborockOperationalStateServer).goHomeTriggered.on(() => this.sendCommand("app_charge"));
        this.endpoint.eventsOf(RoborockRunModeServer).modeSelected.on(mode => this.handleRunMode(mode));
        this.endpoint.eventsOf(RoborockCleanModeServer).modeSelected.on(mode => this.handleCleanMode(mode));
    }

    async onForeignStateChange(id, state) {
        if (this.stopped || !state || !id.startsWith(this.statusPrefix)) {
            return;
        }
        const key = id.slice(this.statusPrefix.length);
        if (!["state", "error_code", "battery", "charge_status", "fan_power", "water_box_mode", "map_status", "clean_percent", "cleaning_info"].includes(key)) {
            return;
        }
        this.status[key] = state.val;
        try {
            await this.updateMatterState(this.status);
        } catch (error) {
            this.adapter.log.warn(`Could not update Matter vacuum state: ${error}`);
        }
    }

    async updateMatterState(status) {
        if (!this.endpoint) {
            return;
        }
        const operationalState = getOperationalState(status);
        await this.endpoint.setStateOf(RoborockOperationalStateServer, {
            operationalState,
            operationalError: { errorStateId: operationalError(status) },
        });
        await this.endpoint.setStateOf(RoborockRunModeServer, {
            currentMode: getRunMode(status),
        });
        await this.endpoint.setStateOf(RoborockCleanModeServer, {
            currentMode: getCleanModeIndex(status),
        });
        await this.endpoint.setStateOf(PowerSourceServer, getBatteryAttributes(status));
        if (this.areas.length && operationalState !== MatterOperationalState.RUNNING && operationalState !== MatterOperationalState.PAUSED) {
            const progress = this.areas.map(area => ({
                areaId: area.areaId,
                status: ServiceArea.OperationalStatus.Pending,
                totalOperationalTime: null,
                estimatedTime: null,
            }));
            await this.endpoint.setStateOf(RoborockServiceAreaServer, { currentArea: null, progress });
        }
    }

    async handleRunMode(mode) {
        if (mode === MatterRunMode.IDLE) {
            await this.sendCommand("app_stop");
            return;
        }
        if (mode !== MatterRunMode.CLEANING) {
            return;
        }
        const selected = this.areas.length ? this.endpoint.stateOf(RoborockServiceAreaServer).selectedAreas : [];
        const areaSelection = groupSelectedAreas(selected, this.areas);
        if (areaSelection?.error) {
            this.adapter.log.warn(areaSelection.error);
            return;
        }
        if (!areaSelection) {
            await this.sendCommand("app_start");
            return;
        }
        await this.startRoomCleaning(areaSelection);
    }

    async startRoomCleaning(selection) {
        if (this.cloudClient && this.cloudDevice) {
            await this.cloudClient.sendRequest(this.cloudDevice, "app_segment_clean", [selection.segmentIds]);
            return;
        }
        const currentMap = this.currentMapId();
        if (currentMap !== selection.mapId) {
            const mapState = `${this.deviceRoot}.commands.load_multi_map`;
            const mapObject = await this.adapter.getForeignObjectAsync(mapState);
            if (!mapObject) {
                this.adapter.log.warn(`Cannot switch to map ${selection.mapId}; this Roborock device has no map-load command.`);
                return;
            }
            await this.adapter.setForeignStateAsync(mapState, { val: selection.mapId, ack: false });
            const switched = await this.waitForMap(selection.mapId);
            if (!switched) {
                this.adapter.log.warn(`Roborock did not confirm switching to map ${selection.mapId}; room cleaning was not started.`);
                return;
            }
        }

        for (const area of this.areas.filter(item => item.mapId === selection.mapId)) {
            await this.adapter.setForeignStateAsync(area.objectId, {
                val: selection.areaIds.includes(area.areaId),
                ack: false,
            });
        }
        await this.sendCommand("app_segment_clean");
    }

    currentMapId() {
        const status = Number(this.status.map_status);
        return Number.isFinite(status) && status < 250 ? status >> 2 : 0;
    }

    async waitForMap(mapId) {
        for (let attempt = 0; attempt < 20; attempt++) {
            const state = await this.adapter.getForeignStateAsync(`${this.statusPrefix}map_status`);
            const mapStatus = Number(state?.val);
            if (Number.isFinite(mapStatus) && mapStatus < 250 && (mapStatus >> 2) === mapId) {
                this.status.map_status = mapStatus;
                return true;
            }
            await new Promise(resolve => setTimeout(resolve, 500));
        }
        return false;
    }

    async handleCleanMode(mode) {
        const payload = getModeCommand(mode);
        if (payload === null) {
            return;
        }
        if (this.cloudClient && this.cloudDevice) {
            const command = JSON.parse(payload);
            await this.cloudClient.sendRequest(this.cloudDevice, "set_custom_mode", [command.fan_power]);
            await this.cloudClient.sendRequest(this.cloudDevice, "set_water_box_custom_mode", [command.water_box_mode]);
            await this.cloudClient.sendRequest(this.cloudDevice, "set_mop_mode", [command.mop_mode]);
            return;
        }
        await this.adapter.setForeignStateAsync(`${this.deviceRoot}.commands.set_clean_motor_mode`, {
            val: payload,
            ack: false,
        });
    }

    async resumeCleaning() {
        const selected = this.areas.length ? this.endpoint.stateOf(RoborockServiceAreaServer).selectedAreas : [];
        await this.sendCommand(selected.length ? "resume_segment_clean" : "app_start");
    }

    async sendCommand(command) {
        if (this.cloudClient && this.cloudDevice) {
            await this.cloudClient.sendRequest(this.cloudDevice, command, []);
            return;
        }
        const commandId = `${this.deviceRoot}.commands.${command}`;
        const object = await this.adapter.getForeignObjectAsync(commandId);
        if (!object) {
            throw new Error(`Roborock command is unavailable: ${command}`);
        }
        await this.adapter.setForeignStateAsync(commandId, { val: true, ack: false });
    }

    async stop(callback) {
        this.stopped = true;
        if (this.statusPollTimer) {
            clearInterval(this.statusPollTimer);
            this.statusPollTimer = null;
        }
        try {
            await this.cloudClient?.stop();
            await this.node?.close();
        } catch (error) {
            this.adapter.log.warn(`Error closing Matter node: ${error}`);
        } finally {
            callback?.();
        }
    }
}
