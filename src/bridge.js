import { DeviceTypeId, ServerNode, VendorId } from "@matter/main";
import { createRequire } from "node:module";
import { PowerSourceServer } from "@matter/main/behaviors";
import { ModeBase, OperationalState, PowerSource, RvcCleanMode, RvcOperationalState, RvcRunMode, ServiceArea } from "@matter/main/clusters";
import { RoboticVacuumCleanerDevice } from "@matter/main/devices";
import { ServiceAreaServer } from "@matter/main/behaviors/service-area";
import { logDebug, sanitizeDebugValue } from "./debug.js";
import { getRoborockRoomMask, parseRoborockMap, renderRoborockMap } from "./rrmap.js";
import {
    buildAreas,
    getBatteryAttributes,
    getCleanModeIndex,
    getModeCommand,
    getMatterAreasAndMaps,
    getOperationalState,
    getRobotOperationalState,
    getRunMode,
    groupSelectedAreas,
    MatterOperationalState,
    MatterRunMode,
    remembersRobotState,
    VACUUM_MODES,
} from "./roborock.js";
import {
    RoborockCleanModeServer,
    RoborockOperationalStateServer,
    RoborockRunModeServer,
} from "./rvc-behaviors.js";
import { RoborockCloudClient } from "./roborock-cloud.js";

const { version: adapterVersion } = createRequire(import.meta.url)("../package.json");
const MAP_REFRESH_INTERVAL = 5 * 60_000;
const MAP_RESTORE_DELAY = 60_000;
const START_DISPLAY_TIMEOUT = 120_000;
const START_DOCK_GRACE = 60_000;
const LIVE_MAP_INTERVAL = 30_000;
const LIVE_MAP_RETRY_LIMIT = 3;
const LIVE_MAP_RETRY_DELAY = 1_000;
const MAX_UNANSWERED_STATUS_POLLS = 4;
const IDLE_ROBOT_STATES = [3, 8, 100];

export function matterSoftwareVersion(version) {
    const match = /^(\d+)\.(\d+)\.(\d+)$/.exec(version);
    if (!match) {
        throw new Error(`Invalid adapter version for Matter: ${version}`);
    }
    const [, major, minor, patch] = match.map(Number);
    const value = major * 1_000_000 + minor * 1_000 + patch;
    if (minor >= 1000 || patch >= 1000 || !Number.isSafeInteger(value) || value > 0xffffffff) {
        throw new Error(`Adapter version exceeds Matter version limits: ${version}`);
    }
    return value;
}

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
const MATTER_OPERATIONAL_STATE_NAMES = new Map(Object.entries(MatterOperationalState).map(([name, value]) => [value, name]));
const MATTER_RUN_MODE_NAMES = new Map(Object.entries(MatterRunMode).map(([name, value]) => [value, name]));
const MATTER_ERROR_STATE_NAMES = new Map(
    Object.entries(RvcOperationalState.ErrorState).map(([name, value]) => [value, name]),
);
const ROBOROCK_ERROR_CODES = new Map([
    [1, 2], [2, 65], [3, 65], [4, 2], [5, 2], [6, 2], [7, 65], [8, 65], [9, 66],
    [10, 2], [11, 2], [12, 1], [13, 1], [14, 2], [15, 2], [16, 65], [17, 2], [18, 2],
    [19, 64], [20, 2], [21, 2], [22, 64], [23, 64], [24, 1], [254, 67], [255, 2],
]);
const REFILL_DOCKS = new Set([
    2, 3, 6, 7, 8, 9, 10, 11, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24, 26,
    27, 28, 29, 30, 31, 32, 33, 34, 35, 37, 38, 39, 40, 41, 42, 43, 44, 45, 46, 49,
]);
const ServiceAreaBase = ServiceAreaServer.withFeatures(
    ServiceArea.Feature.Maps,
    ServiceArea.Feature.ProgressReporting,
);

export class RoborockServiceAreaServer extends ServiceAreaBase {
    selectAreas(request) {
        const areasById = new Map(this.state.supportedAreas.map(area => [area.areaId, area]));
        if (request.newAreas.every(id => areasById.has(id))) {
            const maps = new Set(request.newAreas.map(id => areasById.get(id).mapId));
            if (maps.size > 1) {
                return {
                    status: ServiceArea.SelectAreasStatus.InvalidSet,
                    statusText: "Select rooms from one map at a time.",
                };
            }
        }
        const result = super.selectAreas(request);
        if (result.status === ServiceArea.SelectAreasStatus.Success && request.newAreas.length === 0 &&
            this.state.progress !== undefined) {
            this.state.progress = [];
        }
        return result;
    }
}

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

function numberStatus(value) {
    if (value == null || value === "") return null;
    const number = Number(value);
    return Number.isFinite(number) ? number : null;
}

function operationalError(status, robotState, runMode, vacuumOnly, reportFaults) {
    if (robotState !== MatterOperationalState.ERROR && runMode === MatterRunMode.CLEANING) {
        return OperationalState.ErrorState.NoError;
    }
    const dockError = numberStatus(status?.dock_error_status);
    const shortage = numberStatus(status?.water_shortage_status);
    const dockType = numberStatus(status?.dock_type);
    const dss = numberStatus(status?.dss);
    const hasTankWord = dss !== null && dss !== 0 && ![0, 1, 5].includes(dockType);
    const cleanTank = hasTankWord ? (dss >> 2) & 3 : null;
    const dirtyTank = hasTankWord ? (dss >> 4) & 3 : null;
    const cleanEmpty = dockError === 38 || cleanTank === 1 ||
        (cleanTank === null && shortage !== null && shortage !== 0 &&
            !(REFILL_DOCKS.has(dockType) && dockError !== null && dockError !== 38));
    const dirtyFull = dockError === 39 || dirtyTank === 1;
    if (!vacuumOnly && cleanEmpty) return RvcOperationalState.ErrorState.WaterTankEmpty;
    if (!vacuumOnly && dirtyFull) return RvcOperationalState.ErrorState.DirtyWaterTankFull;
    const errorCode = numberStatus(status?.error_code);
    if (errorCode === 38 || errorCode === 39) {
        return dockError !== null || shortage !== null || cleanTank !== null || dirtyTank !== null ? 0 : null;
    }
    if (errorCode !== null && errorCode !== 0) {
        return reportFaults ? ROBOROCK_ERROR_CODES.get(errorCode) ?? null : OperationalState.ErrorState.NoError;
    }
    if (errorCode === 0 || dockError !== null || shortage !== null || cleanTank !== null || dirtyTank !== null) {
        return OperationalState.ErrorState.NoError;
    }
    return null;
}

function getStationWarnings(status = {}) {
    const dockError = numberStatus(status.dock_error_status);
    const shortage = numberStatus(status.water_shortage_status);
    const dockType = numberStatus(status.dock_type);
    const dss = numberStatus(status.dss);
    const hasTankWord = dss !== null && dss !== 0 && ![0, 1, 5].includes(dockType);
    const cleanTank = hasTankWord ? (dss >> 2) & 3 : null;
    const dirtyTank = hasTankWord ? (dss >> 4) & 3 : null;
    const refillDock = REFILL_DOCKS.has(dockType);
    const warnings = [];
    if (dockError === 38 || cleanTank === 1 ||
        (cleanTank === null && shortage !== null && shortage !== 0 &&
            !(refillDock && dockError !== null && dockError !== 38))) {
        warnings.push("water");
    }
    if (dockError === 39 || dirtyTank === 1) {
        warnings.push("dirtyWater");
    }
    return warnings;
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
        this.lastRobotOperationalState = null;
        this.lastRunMode = MatterRunMode.IDLE;
        this.lastCleanMode = null;
        this.hasLiveCleanMode = false;
        this.selectedCleanMode = null;
        this.cleanModePendingUntil = 0;
        this.unknownErrorCodes = new Set();
        this.pendingStartDisplay = null;
        this.pendingStartTimer = null;
        this.lastDebugStatus = null;
        this.areas = [];
        this.maps = [];
        this.stopped = false;
        this.statusPrefix = "";
        this.cloudClient = null;
        this.cloudDevice = null;
        this.statusPollTimer = null;
        this.unansweredStatusPolls = 0;
        this.mapRefreshTimer = null;
        this.liveMapTimer = null;
        this.liveMapPromise = null;
        this.liveMap = null;
        this.liveMapError = null;
        this.liveMapFailures = 0;
        this.liveMapNextAttempt = 0;
        this.liveMapEpoch = 0;
        this.mapRefreshPromise = null;
        this.cleaningCommandRunning = false;
        this.restoreMapId = null;
        this.restoreNotBefore = 0;
        this.mapRestores = Object.create(null);
        this.publishedAreas = [];
        this.publishedMaps = [];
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

    getWidgetData() {
        const robotState = getOperationalState(this.status, this.lastRobotOperationalState, this.config.chargedBatteryThreshold);
        const runMode = getRunMode(this.status, this.lastRunMode, this.lastRobotOperationalState);
        const cleanMode = this.resolveCleanMode(this.status, runMode);
        const battery = numberStatus(this.status.battery);
        const serviceArea = this.endpoint?.stateOf(RoborockServiceAreaServer);
        const currentArea = this.areas.find(area => area.areaId === serviceArea?.currentArea);
        const stateLabels = new Map([
            [MatterOperationalState.STOPPED, "Stopped"],
            [MatterOperationalState.RUNNING, "Cleaning"],
            [MatterOperationalState.PAUSED, "Paused"],
            [MatterOperationalState.ERROR, "Error"],
            [MatterOperationalState.SEEKING_CHARGER, "Returning to dock"],
            [MatterOperationalState.CHARGING, "Charging"],
            [MatterOperationalState.DOCKED, "Docked"],
            [MatterOperationalState.EMPTYING_DUST_BIN, "Emptying dust bin"],
            [MatterOperationalState.CLEANING_MOP, "Cleaning mop"],
            [MatterOperationalState.UPDATING_MAPS, "Updating maps"],
        ]);
        const errorCode = numberStatus(this.status.error_code);
        return {
            name: this.deviceName(this.config.selectedDeviceId || this.config.deviceId || ""),
            ready: Boolean(this.node),
            state: stateLabels.get(robotState) || "Unknown",
            battery,
            cleanMode,
            roomRepeatsSupported: Boolean(this.cloudClient && this.cloudDevice),
            modes: VACUUM_MODES.map(({ label }, index) => ({ index, label })),
            maps: this.maps.map(({ mapId, name }) => ({ mapId, name })),
            areas: this.areas.map(({ areaId, mapId, segmentId, name }) => ({ areaId, mapId, segmentId, name })),
            currentMapId: this.activeMapNumber(),
            currentRoom: this.isLiveMapTrackingActive() ? currentArea?.name || null : null,
            errorCode: errorCode === 38 || errorCode === 39 ? null : errorCode,
            warnings: getStationWarnings(this.status),
        };
    }

    async handleWidgetCommand(message = {}) {
        if (this.stopped || !this.node) {
            throw new Error("The Roborock bridge is not running.");
        }
        switch (message.action) {
            case "mode": {
                const mode = Number(message.mode);
                if (!Number.isInteger(mode) || !VACUUM_MODES[mode]) {
                    throw new Error("The selected cleaning mode is not available.");
                }
                await this.handleCleanMode(mode);
                return;
            }
            case "start": {
                const areaIds = message.areaIds ?? [];
                if (!Array.isArray(areaIds) || areaIds.some(id => !Number.isSafeInteger(id))) {
                    throw new Error("The selected rooms are invalid.");
                }
                const repeat = message.repeat === undefined ? 1 : message.repeat;
                if (!Number.isInteger(repeat) || repeat < 1 || repeat > 3) {
                    throw new Error("The cleaning cycle count must be between 1 and 3.");
                }
                const selection = groupSelectedAreas(areaIds, this.areas);
                if (selection?.error) {
                    throw new Error(selection.error);
                }
                if (repeat > 1 && (!selection || !this.cloudClient || !this.cloudDevice)) {
                    throw new Error("Multiple cleaning cycles require selected rooms and direct Roborock login.");
                }
                await this.runCleaningCommand(() => selection
                    ? this.startRoomCleaning(selection, "VIS widget room cleaning", repeat)
                    : this.sendCommand("app_start"));
                return;
            }
            case "pause":
                await this.sendCommand("app_pause");
                return;
            case "resume":
                await this.resumeCleaning();
                return;
            case "stop":
                await this.sendCommand("app_stop");
                return;
            case "dock":
                await this.sendCommand("app_charge");
                return;
            default:
                throw new Error("The requested Roborock action is not available.");
        }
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
            if (this.stopped) return;
            this.startMapRefreshTimer();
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
            await this.loadPendingMapRestores();
            this.status = { name: this.cloudDevice.name };
            await this.cloudClient.connectMqtt((duid, status) => this.onDirectStatus(deviceId, duid, status));
            try {
                await this.loadDirectAreas();
            } catch (error) {
                this.adapter.log.warn(`Roborock room maps are unavailable; the adapter will retry: ${error}`);
            }
            if (this.stopped) {
                return;
            }
            await this.createMatterNode(deviceId);
            await this.updateMatterState(this.status);
            await this.node.start();
            await this.pollDirectStatus();
            if (this.stopped) return;
            this.statusPollTimer = setInterval(() => void this.pollDirectStatus(), 15_000);
            this.startLiveMapTimer();
            this.startMapRefreshTimer();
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

    async onDirectStatus(deviceId, duid, status) {
        if (duid !== deviceId) {
            return;
        }
        this.unansweredStatusPolls = 0;
        const previousMap = this.activeMapNumber();
        const wasTracking = this.isLiveMapTrackingActive();
        this.status = { ...this.status, ...status };
        await this.updateMatterState(this.status, { observedState: Object.hasOwn(status, "state") });
        if (Object.hasOwn(status, "state") || Object.hasOwn(status, "map_status")) {
            if (previousMap !== this.activeMapNumber() || wasTracking !== this.isLiveMapTrackingActive()) {
                this.liveMapEpoch++;
                this.liveMap = null;
                this.liveMapNextAttempt = 0;
                await this.updateLiveArea(null);
            }
            if (!this.isLiveMapTrackingActive()) {
                await this.updateLiveArea(null);
            } else {
                void this.pollLiveMap();
            }
        }
    }

    isLiveMapTrackingActive() {
        return getRobotOperationalState(this.status, this.lastRobotOperationalState) === MatterOperationalState.RUNNING;
    }

    activeMapNumber() {
        const status = numberStatus(this.status.map_status);
        return Number.isInteger(status) && status >= 0 && status < 250 ? status >> 2 : null;
    }

    startLiveMapTimer() {
        if (!this.liveMapTimer && !this.stopped) {
            this.liveMapTimer = setInterval(() => void this.pollLiveMap(), LIVE_MAP_INTERVAL);
            this.liveMapTimer.unref();
            void this.pollLiveMap();
        }
    }

    async pollLiveMap() {
        if (!this.cloudClient || !this.cloudDevice || !this.endpoint || this.liveMapPromise || !this.isLiveMapTrackingActive() ||
            this.stopped || Date.now() < this.liveMapNextAttempt ||
            this.mapRefreshPromise || this.cleaningCommandRunning) return;
        try {
            await this.fetchLiveMap();
        } catch (error) {
            this.adapter.log.warn(`Could not refresh the Roborock live map: ${error.message}`);
        }
    }

    async fetchLiveMap() {
        if (this.liveMapPromise) return this.liveMapPromise;
        if (!this.cloudClient || !this.cloudDevice || this.stopped) {
            throw new Error("Direct Roborock connection is not available.");
        }
        if (this.mapRefreshPromise || this.cleaningCommandRunning) {
            throw new Error("The robot is switching maps or starting a cleaning job.");
        }
        const mapNumber = this.activeMapNumber();
        const epoch = this.liveMapEpoch;
        const run = async () => {
            try {
                const assertCurrentMap = () => {
                    if (this.stopped || epoch !== this.liveMapEpoch || mapNumber !== this.activeMapNumber()) {
                        throw new Error("The active map changed while the map was being received.");
                    }
                    if (this.mapRefreshPromise || this.cleaningCommandRunning) {
                        throw new Error("The robot is switching maps or starting a cleaning job.");
                    }
                };
                let data;
                for (let attempt = 1; attempt <= LIVE_MAP_RETRY_LIMIT; attempt++) {
                    assertCurrentMap();
                    data = await this.cloudClient.request(this.cloudDevice, "get_map_v1", [], 10_000, { map: true });
                    assertCurrentMap();
                    const retry = data === "retry" || Array.isArray(data) && data.length === 1 && data[0] === "retry";
                    if (!retry) break;
                    if (attempt === LIVE_MAP_RETRY_LIMIT) {
                        throw new Error("Roborock requested a map retry three times. Check the robot's network connection and try again.");
                    }
                    await new Promise(resolve => setTimeout(resolve, LIVE_MAP_RETRY_DELAY));
                }
                const map = parseRoborockMap(data);
                this.liveMap = { map, mapNumber, receivedAt: Date.now() };
                this.liveMapError = null;
                this.liveMapFailures = 0;
                this.liveMapNextAttempt = Date.now() + LIVE_MAP_INTERVAL;
                await this.updateLiveArea(map);
                return map;
            } catch (error) {
                this.liveMap = null;
                this.liveMapError = error.message;
                if (epoch !== this.liveMapEpoch || mapNumber !== this.activeMapNumber()) {
                    this.liveMapNextAttempt = 0;
                } else {
                    this.liveMapFailures++;
                    this.liveMapNextAttempt = Date.now() + Math.min(600_000, LIVE_MAP_INTERVAL * 2 ** Math.min(this.liveMapFailures - 1, 5));
                }
                if (!this.stopped) await this.updateLiveArea(null);
                throw error;
            }
        };
        this.liveMapPromise = run().finally(() => { this.liveMapPromise = null; });
        return this.liveMapPromise;
    }

    async updateLiveArea(map) {
        if (!this.endpoint?.act || this.stopped) return;
        const mapNumber = this.activeMapNumber();
        const segmentId = map?.robot?.segmentId;
        const matches = this.isLiveMapTrackingActive() && mapNumber !== null && segmentId != null
            ? this.areas.filter(area => area.mapId === mapNumber && area.segmentId === segmentId)
            : [];
        const areaId = matches.length === 1 ? matches[0].areaId : null;
        await this.endpoint.act(async agent => {
            const behavior = agent.get(RoborockServiceAreaServer);
            await agent.context.transaction.begin();
            await agent.context.transaction.addResources(behavior);
            const state = behavior.state;
            const supported = areaId !== null && state.supportedAreas.some(area => area.areaId === areaId);
            const currentArea = supported && this.isLiveMapTrackingActive() && this.activeMapNumber() === mapNumber
                ? areaId : null;
            if (state.currentArea !== currentArea) state.currentArea = currentArea;
            const progress = state.progress.map(entry => ({
                ...entry,
                status: entry.areaId === currentArea ? ServiceArea.OperationalStatus.Operating
                    : entry.status === ServiceArea.OperationalStatus.Operating ? ServiceArea.OperationalStatus.Pending
                        : entry.status,
            }));
            if (JSON.stringify(progress) !== JSON.stringify(state.progress)) state.progress = progress;
        });
    }

    async getLiveMapImage() {
        try {
            return renderRoborockMap(await this.fetchLiveMap());
        } catch (error) {
            this.liveMapError = error.message;
            throw error;
        }
    }

    async getWidgetMap(mapId) {
        const activeMapId = this.activeMapNumber();
        if (!Number.isInteger(mapId) || mapId !== activeMapId) {
            throw new Error("Only the robot's currently active map can be selected on the map.");
        }
        const map = await this.fetchLiveMap();
        if (this.activeMapNumber() !== mapId) {
            throw new Error("The active map changed while the map was being received.");
        }
        return {
            mapId,
            image: renderRoborockMap(map),
            mapWidth: map.width,
            mapHeight: map.height,
            ...getRoborockRoomMask(map),
        };
    }

    getLiveMapStatus() {
        if (this.liveMapError) return `Map unavailable: ${this.liveMapError}`;
        if (!this.liveMap) return "No live map received yet.";
        const { map, mapNumber, receivedAt } = this.liveMap;
        const room = this.areas.find(area => area.mapId === mapNumber && area.segmentId === map.robot?.segmentId);
        return `Map ${mapNumber ?? "unknown"}; robot: ${room?.name ?? "room unknown"}; updated: ${new Date(receivedAt).toISOString()}`;
    }

    async pollDirectStatus() {
        if (!this.cloudClient || !this.cloudDevice || this.stopped) {
            return;
        }
        if (!this.cloudClient.connected) {
            this.unansweredStatusPolls = 0;
            return;
        }
        if (this.unansweredStatusPolls >= MAX_UNANSWERED_STATUS_POLLS) {
            this.unansweredStatusPolls = 0;
            this.adapter.log.warn("Roborock status responses stopped; reconnecting MQTT.");
            this.cloudClient.reconnectMqtt();
            return;
        }
        this.unansweredStatusPolls++;
        try {
            await this.cloudClient.sendRequest(this.cloudDevice, "get_status", []);
        } catch (error) {
            this.unansweredStatusPolls = 0;
            this.adapter.log.warn(`Could not poll Roborock status: ${error}`);
        }
    }

    async readDirectStatus() {
        const result = await this.cloudClient.request(this.cloudDevice, "get_status", []);
        const status = Array.isArray(result) ? result[0] : null;
        if (!status || typeof status !== "object" || !Number.isInteger(status.state) ||
            !Number.isInteger(status.map_status) || status.map_status < 0 || status.map_status >= 250) {
            throw new Error("Roborock did not report a valid state and active map.");
        }
        this.status = { ...this.status, ...status };
        return { state: status.state, mapId: status.map_status >> 2, inCleaning: status.in_cleaning };
    }

    async switchDirectMap(mapId) {
        const current = await this.readDirectStatus();
        if (current.mapId === mapId) {
            return;
        }
        if (!IDLE_ROBOT_STATES.includes(current.state)) {
            throw new Error("Cannot switch maps while the robot is busy.");
        }
        await this.cloudClient.request(this.cloudDevice, "load_multi_map", [mapId]);
        for (let attempt = 0; attempt < 20; attempt++) {
            const status = await this.readDirectStatus();
            if (status.mapId === mapId) {
                return;
            }
            if (!IDLE_ROBOT_STATES.includes(status.state)) {
                throw new Error("Robot became busy while switching maps.");
            }
            await new Promise(resolve => setTimeout(resolve, 500));
        }
        throw new Error(`Roborock did not confirm map ${mapId}.`);
    }

    async loadPendingMapRestores() {
        const state = await this.adapter.getStateAsync("mapRestores");
        if (state?.val) {
            const saved = JSON.parse(String(state.val));
            if (saved?.version !== 1 || !saved.devices || typeof saved.devices !== "object" ||
                Array.isArray(saved.devices) || Object.entries(saved.devices).some(([deviceId, pending]) =>
                    !/^[\w-]+$/.test(deviceId) || !pending || !Number.isInteger(pending.mapId) ||
                    pending.mapId < 0 || pending.mapId > 62 || !Number.isSafeInteger(pending.notBefore) ||
                    pending.notBefore < 0)) {
                throw new Error("Stored pending map restorations are invalid.");
            }
            this.mapRestores = Object.assign(Object.create(null), saved.devices);
        } else {
            this.mapRestores = Object.create(null);
        }
        const pending = this.mapRestores[this.cloudDevice.duid];
        this.restoreMapId = pending?.mapId ?? null;
        this.restoreNotBefore = pending?.notBefore ?? 0;
    }

    async setPendingMapRestore(mapId) {
        const restores = Object.assign(Object.create(null), this.mapRestores);
        if (mapId === null) {
            delete restores[this.cloudDevice.duid];
        } else {
            restores[this.cloudDevice.duid] = { mapId, notBefore: Date.now() + MAP_RESTORE_DELAY };
        }
        await this.adapter.setStateAsync("mapRestores", {
            val: JSON.stringify({ version: 1, devices: restores }),
            ack: true,
        });
        this.mapRestores = restores;
        this.restoreMapId = mapId;
        this.restoreNotBefore = restores[this.cloudDevice.duid]?.notBefore ?? 0;
    }

    async fetchDirectAreas({ allowPartial = false } = {}) {
        if (this.restoreMapId !== null) {
            if (Date.now() < this.restoreNotBefore) {
                throw new Error("Waiting for the previous map switch to settle before restoring the original map.");
            }
            await this.switchDirectMap(this.restoreMapId);
            await this.setPendingMapRestore(null);
        }
        const initial = await this.readDirectStatus();
        if (!IDLE_ROBOT_STATES.includes(initial.state)) {
            throw new Error("Robot is busy; rooms can only be refreshed when it is idle.");
        }
        const result = await this.cloudClient.request(this.cloudDevice, "get_multi_maps_list", []);
        const mapInfo = Array.isArray(result) ? result[0]?.map_info : null;
        if (!Array.isArray(mapInfo) || !mapInfo.length) {
            throw new Error("Roborock did not return a map list.");
        }
        const maps = [];
        const areas = [];
        const seenMaps = new Set();
        const roomNames = new Map((this.cloudClient.homeData?.rooms || []).map(room => [String(room.id), room.name]));
        for (const map of mapInfo) {
            if (!Number.isInteger(map?.mapFlag) || map.mapFlag < 0 || map.mapFlag > 62 || seenMaps.has(map.mapFlag)) {
                throw new Error("Roborock returned an invalid or duplicate map ID.");
            }
            seenMaps.add(map.mapFlag);
        }
        if (!seenMaps.has(initial.mapId)) {
            throw new Error(`The active map ${initial.mapId} is missing from the Roborock map list.`);
        }
        let restoreRecorded = false;
        let switchUncertain = false;
        try {
            for (const map of mapInfo) {
                const mapId = map?.mapFlag;
                if (this.stopped) {
                    throw new Error("Adapter is stopping.");
                }
                try {
                    if (mapId !== initial.mapId && !restoreRecorded) {
                        await this.setPendingMapRestore(initial.mapId);
                        restoreRecorded = true;
                    }
                    try {
                        await this.switchDirectMap(mapId);
                    } catch (error) {
                        switchUncertain = true;
                        throw error;
                    }
                    const mapping = await this.cloudClient.request(this.cloudDevice, "get_room_mapping", []);
                    const after = await this.readDirectStatus();
                    if (after.mapId !== mapId || !IDLE_ROBOT_STATES.includes(after.state) || !Array.isArray(mapping) ||
                        (mapping.length === 0 && this.areas.some(area => area.mapId === mapId))) {
                        throw new Error(`Could not verify room mapping for map ${mapId}.`);
                    }
                    const mapped = [];
                    for (const entry of mapping) {
                        if (!Array.isArray(entry) || entry.length < 2 || !Number.isInteger(entry[0]) ||
                            entry[0] < 0 || entry[0] >= 1_000_000 ||
                            !["string", "number"].includes(typeof entry[1]) || String(entry[1]).trim() === "" ||
                            mapped.some(area => area.segmentId === entry[0])) {
                            throw new Error(`Roborock returned invalid room mapping for map ${mapId}.`);
                        }
                        const areaId = mapId * 1_000_000 + entry[0];
                        const roomId = String(entry[1]);
                        const previous = this.areas.find(area => area.areaId === areaId && area.roomId === roomId);
                        const cloudName = roomNames.get(roomId);
                        mapped.push({
                            areaId, mapId, segmentId: entry[0], roomId, objectId: "",
                            name: typeof cloudName === "string" && cloudName.trim()
                                ? cloudName : previous?.name || `Room ${roomId}`,
                        });
                    }
                    if (mapped.length) {
                        maps.push({ mapId, name: typeof map.name === "string" && map.name.trim() ? map.name : `Map ${mapId}` });
                        areas.push(...mapped);
                    }
                } catch (error) {
                    if (!allowPartial || switchUncertain) throw error;
                    this.adapter.log.warn(`Could not refresh rooms for map ${mapId}; retaining previous rooms: ${error}`);
                    const previousMap = this.maps.find(item => item.mapId === mapId);
                    const previousAreas = this.areas.filter(area => area.mapId === mapId);
                    if (previousMap && previousAreas.length) {
                        maps.push({ ...previousMap, name: typeof map.name === "string" && map.name.trim() ? map.name : previousMap.name });
                        areas.push(...previousAreas);
                    }
                }
            }
        } finally {
            if (restoreRecorded) {
                try {
                    await this.switchDirectMap(initial.mapId);
                    if (!switchUncertain) {
                        await this.setPendingMapRestore(null);
                    }
                } catch (error) {
                    throw new Error(`Could not restore the original map ${initial.mapId}: ${error}`);
                }
            }
        }
        return { maps, areas };
    }

    async loadDirectAreas() {
        const { maps, areas } = await this.fetchDirectAreas({ allowPartial: true });
        this.maps = maps;
        this.areas = areas;
        if (areas.length) {
            this.adapter.log.info(`Loaded ${areas.length} Roborock room(s) on ${maps.length} map(s).`);
        } else {
            this.adapter.log.warn("No Roborock rooms were loaded; the adapter will retry while the robot is idle.");
        }
    }

    deviceName(deviceId) {
        return String(this.config.deviceName || "").trim() ||
            String(this.status.name || "").trim() || `Roborock ${deviceId}`;
    }

    async syncConfiguredDeviceName() {
        const name = String(this.config.deviceName || "").trim();
        if (!name) {
            return;
        }
        if (Buffer.byteLength(name, "utf8") > 32) {
            throw new Error("The configured Matter device name must not exceed 32 UTF-8 bytes.");
        }
        await this.node.set({ basicInformation: { nodeLabel: name } });
    }

    async readStatus() {
        const keys = [
            "state",
            "error_code",
            "battery",
            "charge_status",
            "fan_power",
            "water_box_mode",
            "water_box_custom_mode",
            "dock_error_status",
            "water_shortage_status",
            "dock_type",
            "dss",
            "map_status",
            "clean_percent",
            "cleaning_info",
            "in_cleaning",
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
            const result = await this.fetchAdapterAreas();
            this.areas = result.areas;
            this.maps = result.maps;
        } catch (error) {
            this.adapter.log.warn(`Roborock room maps are unavailable; the adapter will retry: ${error}`);
            this.areas = [];
            this.maps = [];
        }
    }

    async fetchAdapterAreas() {
        const floors = await this.adapter.getForeignObjectsAsync(`${this.deviceRoot}.floors.*`, "folder");
        const floorObjects = await this.adapter.getForeignObjectsAsync(`${this.deviceRoot}.floors.*.*`, "state");
        return buildAreas(floorObjects, floors);
    }

    startMapRefreshTimer() {
        if (!this.stopped && !this.mapRefreshTimer) {
            this.mapRefreshTimer = setInterval(() => void this.refreshAreas(), MAP_REFRESH_INTERVAL);
        }
    }

    refreshAreas() {
        if (this.stopped || this.cleaningCommandRunning || this.mapRefreshPromise || !this.endpoint) {
            return this.mapRefreshPromise;
        }
        this.mapRefreshPromise = this.performMapRefresh().catch(error => {
            if (!this.stopped || this.restoreMapId !== null) {
                this.adapter.log.warn(`Could not refresh Roborock room maps; retaining previous rooms: ${error}`);
            }
        }).finally(() => {
            this.mapRefreshPromise = null;
        });
        return this.mapRefreshPromise;
    }

    async performMapRefresh() {
        let result;
        if (this.cloudClient && this.cloudDevice) {
            const status = await this.readDirectStatus();
            if (!IDLE_ROBOT_STATES.includes(status.state)) return;
            try {
                await this.cloudClient.loadHomeData();
            } catch (error) {
                this.adapter.log.warn(`Could not refresh Roborock room names; retaining known names: ${error}`);
            }
            if (this.stopped) return;
            result = await this.fetchDirectAreas({ allowPartial: true });
        } else {
            if (!IDLE_ROBOT_STATES.includes(Number(this.status.state))) return;
            result = await this.fetchAdapterAreas();
            if (!result.areas.length && this.areas.length) {
                throw new Error("The Roborock adapter returned no rooms.");
            }
        }
        if (!this.stopped) {
            const previousCount = this.areas.length;
            const previousMapCount = this.maps.length;
            await this.publishAreas(result);
            if (!result.areas.length) {
                this.adapter.log.warn("No Roborock rooms are available after the map refresh.");
            } else if (result.areas.length !== previousCount || result.maps.length !== previousMapCount) {
                this.adapter.log.info(`Updated Roborock rooms: ${result.areas.length} room(s) on ${result.maps.length} map(s).`);
            }
        }
    }

    async publishAreas({ areas, maps }) {
        let published;
        let availableAreas;
        await this.endpoint.act(async agent => {
            const behavior = agent.get(RoborockServiceAreaServer);
            const transaction = agent.context.transaction;
            await transaction.begin();
            await transaction.addResources(behavior);
            const state = behavior.state;
            const referencedIds = new Set([
                ...state.selectedAreas,
                ...state.progress.map(item => item.areaId),
                ...(state.currentArea === null ? [] : [state.currentArea]),
            ]);
            availableAreas = areas.filter(area => {
                if (!state.selectedAreas.includes(area.areaId)) return true;
                const previous = this.publishedAreas.find(item => item.areaId === area.areaId);
                return !previous || previous.roomId === undefined || area.roomId === undefined ||
                    previous.roomId === area.roomId;
            });
            const visibleAreas = [...availableAreas];
            const visibleMaps = [...maps];
            for (const previous of this.publishedAreas) {
                if (!referencedIds.has(previous.areaId) || visibleAreas.some(area => area.areaId === previous.areaId)) {
                    continue;
                }
                visibleAreas.push(previous);
                if (!visibleMaps.some(map => map.mapId === previous.mapId)) {
                    const map = this.publishedMaps.find(item => item.mapId === previous.mapId);
                    if (!map) throw new Error(`Missing previous map ${previous.mapId}.`);
                    visibleMaps.push(map);
                }
            }
            const { supportedAreas, supportedMaps } = getMatterAreasAndMaps(visibleAreas, visibleMaps);
            if (JSON.stringify(state.supportedMaps) !== JSON.stringify(supportedMaps)) {
                state.supportedMaps = supportedMaps;
            }
            if (JSON.stringify(state.supportedAreas) !== JSON.stringify(supportedAreas)) {
                state.supportedAreas = supportedAreas;
            }
            published = { areas: visibleAreas, maps: visibleMaps };
        });
        this.areas = availableAreas;
        this.maps = maps;
        this.publishedAreas = published.areas;
        this.publishedMaps = published.maps;
    }

    async createMatterNode(deviceId) {
        const setup = matterSetupValues(this.config);
        const name = this.deviceName(deviceId);
        if (String(this.config.deviceName || "").trim() && Buffer.byteLength(name, "utf8") > 32) {
            throw new Error("The configured Matter device name must not exceed 32 UTF-8 bytes.");
        }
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
                softwareVersion: matterSoftwareVersion(adapterVersion),
                softwareVersionString: adapterVersion,
                reachable: true,
            },
        });
        await this.syncConfiguredDeviceName();

        const endpointType = RoboticVacuumCleanerDevice.with(
            RoborockOperationalStateServer,
            RoborockRunModeServer,
            RoborockCleanModeServer,
            RoborockServiceAreaServer,
            PowerSourceServer.withFeatures(PowerSource.Feature.Battery, PowerSource.Feature.Rechargeable),
        );
        const { supportedAreas, supportedMaps } = getMatterAreasAndMaps(this.areas, this.maps);
        const { operationalState, runMode } = this.resolveMatterStatus(this.status);
        const cleanMode = this.resolveCleanMode(this.status, runMode);
        const error = this.getOperationalError(this.status, runMode);
        this.endpoint = await this.node.add(endpointType, {
            id: "roborock-vacuum",
            rvcOperationalState: {
                operationalStateList: DEFAULT_OPERATIONAL_STATES.filter(state =>
                    (this.config.extendedOperationalStates !== false ||
                        ![MatterOperationalState.SEEKING_CHARGER, MatterOperationalState.EMPTYING_DUST_BIN,
                            MatterOperationalState.CLEANING_MOP, MatterOperationalState.UPDATING_MAPS].includes(state)) &&
                    (this.config.chargingDockedStates !== false ||
                        ![MatterOperationalState.CHARGING, MatterOperationalState.DOCKED].includes(state)),
                ).map(operationalStateId => ({ operationalStateId })),
                operationalState: error ? MatterOperationalState.ERROR : operationalState,
                operationalError: { errorStateId: error ?? OperationalState.ErrorState.NoError },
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
                currentMode: runMode,
            },
            rvcCleanMode: {
                supportedModes: matterModes(),
                currentMode: cleanMode,
            },
            serviceArea: {
                supportedAreas,
                supportedMaps,
                selectedAreas: [],
                currentArea: null,
                progress: [],
            },
            powerSource: getBatteryAttributes(this.status),
        });
        this.publishedAreas = this.areas;
        this.publishedMaps = this.maps;

        this.endpoint.eventsOf(RoborockOperationalStateServer).pauseTriggered.on(async () => {
            this.logMatterCommand("RVC OperationalState.Pause", [{ method: "app_pause", params: [] }]);
            await this.sendCommand("app_pause");
            this.clearStartDisplay();
        });
        this.endpoint.eventsOf(RoborockOperationalStateServer).resumeTriggered.on(() => this.resumeCleaning());
        this.endpoint.eventsOf(RoborockOperationalStateServer).goHomeTriggered.on(async () => {
            this.logMatterCommand("RVC OperationalState.GoHome", [{ method: "app_charge", params: [] }]);
            await this.sendCommand("app_charge");
            this.clearStartDisplay();
        });
        this.endpoint.eventsOf(RoborockRunModeServer).modeSelected.on(mode => this.handleRunMode(mode));
        this.endpoint.eventsOf(RoborockCleanModeServer).modeSelected.on(mode => this.handleCleanMode(mode));
    }

    async onForeignStateChange(id, state) {
        if (this.stopped || !state || !id.startsWith(this.statusPrefix)) {
            return;
        }
        const key = id.slice(this.statusPrefix.length);
        if (!["state", "error_code", "battery", "charge_status", "fan_power", "water_box_mode",
            "water_box_custom_mode", "dock_error_status", "water_shortage_status", "dock_type", "dss",
            "map_status", "clean_percent", "cleaning_info", "in_cleaning"].includes(key)) {
            logDebug(this.adapter, this.config, "Roborock adapter status", {
                field: key,
                value: state.val,
                translation: "not consumed by the Matter state mapper",
            });
            return;
        }
        this.status[key] = state.val;
        try {
            await this.updateMatterState(this.status, { observedState: key === "state" });
        } catch (error) {
            this.adapter.log.warn(`Could not update Matter vacuum state: ${error}`);
        }
    }

    resolveMatterStatus(status) {
        const previousState = this.lastRobotOperationalState;
        const operationalState = getOperationalState(status, previousState, this.config.chargedBatteryThreshold, {
            extendedStates: this.config.extendedOperationalStates,
            chargingStates: this.config.chargingDockedStates,
            faultReporting: this.config.faultReporting,
        });
        const runMode = getRunMode(status, this.lastRunMode, previousState);
        if (remembersRobotState(status)) {
            this.lastRobotOperationalState = getRobotOperationalState(status, previousState);
        }
        this.lastRunMode = runMode;
        return { operationalState, runMode };
    }

    resolveCleanMode(status, runMode) {
        const robotState = getRobotOperationalState(status, this.lastRobotOperationalState);
        const active = runMode === MatterRunMode.CLEANING &&
            [MatterOperationalState.RUNNING, MatterOperationalState.PAUSED].includes(robotState);
        const hasLiveMode = numberStatus(status.fan_power) !== null ||
            numberStatus(status.water_box_mode ?? status.water_box_custom_mode) !== null;
        const live = hasLiveMode ? getCleanModeIndex(status) : null;
        if (this.cleanModePendingUntil && active) {
            if (this.cleanModePendingUntil === Infinity) {
                this.cleanModePendingUntil = Date.now() + START_DISPLAY_TIMEOUT;
            }
            if (live === this.selectedCleanMode ||
                this.selectedCleanMode === 0 && live >= 3 && live <= 6 ||
                Date.now() >= this.cleanModePendingUntil) {
                this.cleanModePendingUntil = 0;
            } else {
                return this.selectedCleanMode;
            }
        }
        if (live !== null && (active || (!this.hasLiveCleanMode && this.selectedCleanMode === null))) {
            this.lastCleanMode = live;
            this.hasLiveCleanMode = true;
        }
        if (this.lastCleanMode === null) this.lastCleanMode = live ?? 0;
        return active ? this.lastCleanMode : this.selectedCleanMode ?? this.lastCleanMode;
    }

    getOperationalError(status, runMode) {
        if (this.config.faultAttribute === false) return null;
        const robotState = getRobotOperationalState(status, this.lastRobotOperationalState);
        const vacuumOnly = this.selectedCleanMode !== null && ![1, 2].includes(this.selectedCleanMode);
        const code = numberStatus(status?.error_code);
        if (this.config.faultReporting !== false && code !== null && code !== 0 &&
            code !== 38 && code !== 39 && !ROBOROCK_ERROR_CODES.has(code) && !this.unknownErrorCodes.has(code)) {
            this.unknownErrorCodes.add(code);
            this.adapter.log?.warn?.(`Unknown Roborock error code ${code}; no Matter error mapping is available.`);
        }
        return operationalError(status, robotState, runMode, vacuumOnly, this.config.faultReporting !== false);
    }

    async updateMatterState(status, { observedState = false } = {}) {
        let { operationalState, runMode } = this.resolveMatterStatus(status);
        const pending = this.pendingStartDisplay;
        if (pending && observedState) {
            const rawState = Number(status.state);
            const robotState = getRobotOperationalState(status, this.lastRobotOperationalState);
            if (robotState === MatterOperationalState.RUNNING) {
                this.clearStartDisplay();
            } else if (robotState === MatterOperationalState.ERROR) {
                this.clearStartDisplay();
            } else if (rawState !== 1 &&
                !([8, 100].includes(rawState) && Date.now() - pending.startedAt < START_DOCK_GRACE) &&
                ++pending.contradictions >= 2) {
                this.clearStartDisplay();
            }
        }
        if (this.pendingStartDisplay) {
            operationalState = MatterOperationalState.RUNNING;
            runMode = MatterRunMode.CLEANING;
            this.lastRunMode = runMode;
        }
        const cleanMode = this.resolveCleanMode(status, runMode);
        const error = this.getOperationalError(status, runMode);
        const previousError = this.endpoint?.stateOf?.(RoborockOperationalStateServer)?.operationalError?.errorStateId;
        if ((error !== null && error !== OperationalState.ErrorState.NoError) ||
            (error === null && previousError && operationalState !== MatterOperationalState.RUNNING)) {
            operationalState = MatterOperationalState.ERROR;
        }
        this.logDebugStatus(status, operationalState, runMode, cleanMode, error);
        if (!this.endpoint) {
            return;
        }
        await this.endpoint.setStateOf(RoborockOperationalStateServer, {
            operationalState,
            ...(error === null ? {} : { operationalError: { errorStateId: error } }),
        });
        await this.endpoint.setStateOf(RoborockRunModeServer, {
            currentMode: runMode,
        });
        await this.endpoint.setStateOf(RoborockCleanModeServer, {
            currentMode: cleanMode,
        });
        await this.endpoint.setStateOf(PowerSourceServer, getBatteryAttributes(status));
    }

    logDebugStatus(status, operationalState, runMode, cleanMode, matterErrorState) {
        if (this.config.debugMode !== true || typeof this.adapter.log?.info !== "function") {
            return;
        }
        const matterBattery = getBatteryAttributes(status);
        const rawChargeStatus = status.charge_status == null || status.charge_status === ""
            ? NaN
            : Number(status.charge_status);
        const matterChargeStateLabels = {
            0: "Unknown",
            1: "IsCharging",
            2: "IsAtFullCharge",
            3: "IsNotCharging",
        };
        const snapshot = {
            roborockStatus: status,
            matterOperationalState: operationalState,
            matterStartStateTemporary: this.pendingStartDisplay !== null,
            matterOperationalStateName: MATTER_OPERATIONAL_STATE_NAMES.get(operationalState) ?? "Unknown",
            matterRunMode: runMode,
            matterRunModeName: MATTER_RUN_MODE_NAMES.get(runMode) ?? "Unknown",
            matterCleanMode: cleanMode,
            matterCleanModeName: VACUUM_MODES[cleanMode]?.label ?? "Unknown",
            roborockBatteryPercent: status.battery ?? null,
            roborockChargeStatus: status.charge_status ?? null,
            roborockChargeStatusLabel: !Number.isFinite(rawChargeStatus)
                ? "Unknown"
                : rawChargeStatus === 0 ? "NotCharging" : "Charging",
            matterOperationalError: matterErrorState,
            matterOperationalErrorName: MATTER_ERROR_STATE_NAMES.get(matterErrorState) ?? "Unknown",
            matterBattery: {
                ...matterBattery,
                batPercent: matterBattery.batPercentRemaining === null
                    ? null
                    : matterBattery.batPercentRemaining / 2,
                batChargeStateLabel: matterChargeStateLabels[matterBattery.batChargeState] ?? "Unknown",
            },
        };
        const serialized = JSON.stringify(sanitizeDebugValue(snapshot));
        if (serialized === this.lastDebugStatus) {
            return;
        }
        this.lastDebugStatus = serialized;
        this.adapter.log.info(`[Diagnostics] Roborock/Matter status and translation: ${serialized}`);
    }

    logMatterCommand(command, roborockCommands) {
        logDebug(this.adapter, this.config, "Matter command translated to Roborock", {
            matterCommand: command,
            roborockCommands,
        });
    }

    clearStartDisplay() {
        clearTimeout(this.pendingStartTimer);
        this.pendingStartTimer = null;
        this.pendingStartDisplay = null;
    }

    startDisplay() {
        this.clearStartDisplay();
        const pending = { startedAt: Date.now(), contradictions: 0 };
        this.pendingStartDisplay = pending;
        const publish = () => {
            if (!this.stopped && this.pendingStartDisplay === pending) {
                void this.updateMatterState(this.status).catch(error =>
                    this.adapter.log.warn(`Could not update temporary Matter start state: ${error}`));
            }
        };
        setImmediate(publish);
        this.pendingStartTimer = setTimeout(() => {
            if (this.pendingStartDisplay !== pending) return;
            this.clearStartDisplay();
            if (!this.stopped) {
                void this.updateMatterState(this.status).catch(error =>
                    this.adapter.log.warn(`Could not restore Matter state after start: ${error}`));
            }
        }, START_DISPLAY_TIMEOUT);
        this.pendingStartTimer.unref();
    }

    async handleRunMode(mode) {
        if (mode === MatterRunMode.IDLE) {
            this.logMatterCommand("RVC RunMode.ChangeToMode(Idle)", [{ method: "app_stop", params: [] }]);
            await this.sendCommand("app_stop");
            this.clearStartDisplay();
            return;
        }
        if (mode !== MatterRunMode.CLEANING) {
            return;
        }
        await this.runCleaningCommand(async () => {
            return this.startSelectedCleaning();
        });
    }

    async startSelectedCleaning(matterCommand = "RVC RunMode.ChangeToMode(Cleaning)") {
        const selected = this.endpoint.stateOf(RoborockServiceAreaServer).selectedAreas;
        const areaSelection = groupSelectedAreas(selected, this.areas);
        if (areaSelection?.error) {
            this.adapter.log.warn(areaSelection.error);
            throw new Error(areaSelection.error);
        }
        if (!areaSelection) {
            this.logMatterCommand(matterCommand, [{ method: "app_start", params: [] }]);
            await this.sendCommand("app_start");
            return;
        }
        return this.startRoomCleaning(areaSelection, matterCommand);
    }

    async runCleaningCommand(command) {
        if (this.stopped || this.mapRefreshPromise || this.cleaningCommandRunning) {
            const message = "Cannot start or resume cleaning while a map update or another cleaning command is running.";
            this.adapter.log.warn(message);
            throw new Error(message);
        }
        if (this.restoreMapId !== null) {
            const message = `Cannot start or resume cleaning until map ${this.restoreMapId} is restored.`;
            this.adapter.log.warn(message);
            throw new Error(message);
        }
        this.cleaningCommandRunning = true;
        try {
            const sent = await command();
            if (!this.stopped && sent !== false && getRobotOperationalState(this.status) !== MatterOperationalState.RUNNING) {
                this.startDisplay();
            }
        } catch (error) {
            this.adapter.log.warn(`Roborock cleaning command failed: ${error}`);
            throw error;
        } finally {
            this.cleaningCommandRunning = false;
        }
    }

    async startRoomCleaning(selection, matterCommand, repeat = 1) {
        const segments = {
            mapId: selection.mapId,
            segments: selection.segmentIds,
            repeat,
        };
        this.logMatterCommand(matterCommand, [{
            method: "app_segment_clean",
            params: this.cloudClient ? [{ segments: selection.segmentIds, repeat }] : segments,
        }]);
        if (this.cloudClient && this.cloudDevice) {
            await this.switchDirectMap(selection.mapId);
            await this.cloudClient.request(this.cloudDevice, "app_segment_clean", [{
                segments: selection.segmentIds,
                repeat,
            }]);
            return;
        }
        const currentMap = this.currentMapId();
        if (currentMap !== selection.mapId) {
            const mapState = `${this.deviceRoot}.commands.load_multi_map`;
            const mapObject = await this.adapter.getForeignObjectAsync(mapState);
            if (!mapObject) {
                this.adapter.log.warn(`Cannot switch to map ${selection.mapId}; this Roborock device has no map-load command.`);
                return false;
            }
            logDebug(this.adapter, this.config, "Roborock adapter command requested", {
                state: mapState,
                value: selection.mapId,
            });
            await this.adapter.setForeignStateAsync(mapState, { val: selection.mapId, ack: false });
            const switched = await this.waitForMap(selection.mapId);
            if (!switched) {
                this.adapter.log.warn(`Roborock did not confirm switching to map ${selection.mapId}; room cleaning was not started.`);
                return false;
            }
        }

        for (const area of this.areas.filter(item => item.mapId === selection.mapId)) {
            logDebug(this.adapter, this.config, "Roborock adapter room selection", {
                state: area.objectId,
                selected: selection.areaIds.includes(area.areaId),
            });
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
        const command = JSON.parse(payload);
        const robCommands = this.cloudClient
            ? [
                { method: "set_custom_mode", params: [command.fan_power] },
                { method: "set_water_box_custom_mode", params: [command.water_box_mode] },
                { method: "set_mop_mode", params: [command.mop_mode] },
            ]
            : [{ state: `${this.deviceRoot}.commands.set_clean_motor_mode`, value: payload }];
        this.logMatterCommand(`RVC CleanMode.ChangeToMode(${VACUUM_MODES[mode]?.label ?? mode})`, robCommands);
        if (this.cloudClient && this.cloudDevice) {
            await this.cloudClient.sendRequest(this.cloudDevice, "set_custom_mode", [command.fan_power]);
            await this.cloudClient.sendRequest(this.cloudDevice, "set_water_box_custom_mode", [command.water_box_mode]);
            await this.cloudClient.sendRequest(this.cloudDevice, "set_mop_mode", [command.mop_mode]);
        } else {
            await this.adapter.setForeignStateAsync(`${this.deviceRoot}.commands.set_clean_motor_mode`, {
                val: payload,
                ack: false,
            });
        }
        this.selectedCleanMode = mode;
        this.lastCleanMode = mode;
        const robotState = getRobotOperationalState(this.status, this.lastRobotOperationalState);
        this.cleanModePendingUntil = [MatterOperationalState.RUNNING, MatterOperationalState.PAUSED].includes(robotState)
            ? Date.now() + START_DISPLAY_TIMEOUT
            : Infinity;
    }

    async resumeCleaning() {
        await this.runCleaningCommand(async () => {
            let inCleaning = this.status.in_cleaning;
            if ([8, 100].includes(Number(this.status.state)) && this.cloudClient && this.cloudDevice) {
                ({ inCleaning } = await this.readDirectStatus());
            }
            if ([8, 100].includes(Number(this.status.state)) &&
                (inCleaning === 0 || inCleaning === "0")) {
                return this.startSelectedCleaning("RVC OperationalState.Resume");
            }
            const selected = this.endpoint.stateOf(RoborockServiceAreaServer).selectedAreas;
            const selection = groupSelectedAreas(selected, this.areas);
            if (selection?.error) {
                throw new Error(selection.error);
            }
            const command = selected.length ? "resume_segment_clean" : "app_start";
            this.logMatterCommand("RVC OperationalState.Resume", [{ method: command, params: [] }]);
            await this.sendCommand(command);
        });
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
        logDebug(this.adapter, this.config, "Roborock adapter command requested", {
            state: commandId,
            value: true,
        });
        await this.adapter.setForeignStateAsync(commandId, { val: true, ack: false });
    }

    async stop(callback) {
        this.stopped = true;
        this.clearStartDisplay();
        if (this.statusPollTimer) {
            clearInterval(this.statusPollTimer);
            this.statusPollTimer = null;
        }
        if (this.mapRefreshTimer) {
            clearInterval(this.mapRefreshTimer);
            this.mapRefreshTimer = null;
        }
        if (this.liveMapTimer) {
            clearInterval(this.liveMapTimer);
            this.liveMapTimer = null;
        }
        try {
            await this.mapRefreshPromise;
            await this.cloudClient?.stop();
            await this.node?.close();
        } catch (error) {
            this.adapter.log.warn(`Error closing Matter node: ${error}`);
        } finally {
            callback?.();
        }
    }
}
