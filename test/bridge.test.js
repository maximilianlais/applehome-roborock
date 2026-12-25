import test from "node:test";
import assert from "node:assert/strict";
import { matterSoftwareVersion, RoborockMatterBridge, RoborockServiceAreaServer } from "../src/bridge.js";
import { OperationalState, ServiceArea } from "@matter/main/clusters";
import { Crypto, Entropy, Environment, MockCrypto, MockStorageService, Network, NetworkSimulator, ServerNode } from "@matter/main";
import { OnOffLightDevice } from "@matter/main/devices";
import { getMatterAreasAndMaps, MatterRunMode } from "../src/roborock.js";
import { RoborockOperationalStateServer, RoborockRunModeServer } from "../src/rvc-behaviors.js";

test("reconnects after repeated unanswered status polls and resets on status", async () => {
    const warnings = [];
    const bridge = new RoborockMatterBridge({ config: {}, log: { warn: message => warnings.push(message) } });
    let polls = 0;
    let reconnects = 0;
    bridge.cloudDevice = { duid: "test" };
    bridge.cloudClient = {
        connected: true,
        sendRequest: async () => { polls++; },
        reconnectMqtt() { reconnects++; this.connected = false; },
    };
    bridge.updateMatterState = async () => {};
    for (let i = 0; i < 3; i++) await bridge.pollDirectStatus();
    await bridge.onDirectStatus("test", "other", { battery: 90 });
    assert.equal(bridge.unansweredStatusPolls, 3);
    await bridge.onDirectStatus("test", "test", { battery: 90 });
    assert.equal(bridge.unansweredStatusPolls, 0);
    for (let i = 0; i < 5; i++) await bridge.pollDirectStatus();
    assert.equal(polls, 7);
    assert.equal(reconnects, 1);
    await bridge.pollDirectStatus();
    assert.equal(reconnects, 1);
    assert.match(warnings[0], /status responses stopped/);
    bridge.cloudClient.connected = true;
    await bridge.pollDirectStatus();
    assert.equal(polls, 8);
    bridge.stopped = true;
    await bridge.pollDirectStatus();
    assert.equal(polls, 8);
});

test("provides the Matter QR code and reports active controller sessions", () => {
    const bridge = new RoborockMatterBridge({
        config: {
            username: "legacy-user",
            roborock: { username: "nested-user" },
            matter: { matterPort: 5541 },
        },
    });

    assert.equal(bridge.config.username, "nested-user");
    assert.equal(bridge.config.matterPort, 5541);
    assert.equal(bridge.getMatterPairingCode(), "");
    assert.equal(bridge.getMatterManualPairingCode(), "");
    assert.equal(bridge.getMatterConnectionStatus(), "Matter bridge is not running.");

    bridge.node = {
        state: {
            commissioning: { pairingCodes: { qrPairingCode: "MT:sample-qr", manualPairingCode: "01234567890" } },
            sessions: {
                sessions: {
                    active: { fabric: { fabricId: "fabric" } },
                    commissioning: {},
                },
            },
        },
    };

    assert.equal(bridge.getMatterPairingCode(), "MT:sample-qr");
    assert.equal(bridge.getMatterManualPairingCode(), "01234567890");
    assert.equal(bridge.getMatterConnectionStatus(), "Connected Matter controller(s): 1.");
});

test("provides VIS widget state including the active room when position is known", () => {
    const bridge = Object.create(RoborockMatterBridge.prototype);
    Object.assign(bridge, {
        adapter: { config: { deviceName: "Roborock test" } },
        status: { state: 5, battery: 84, fan_power: 102, water_box_mode: 203, map_status: 0 },
        lastRobotOperationalState: null,
        lastRunMode: MatterRunMode.IDLE,
        lastCleanMode: null,
        selectedCleanMode: null,
        cleanModePendingUntil: 0,
        hasLiveCleanMode: false,
        maps: [{ mapId: 0, name: "Ground floor" }],
        areas: [{ areaId: 16, mapId: 0, segmentId: 16, name: "Kitchen" }],
        endpoint: { stateOf: () => ({ currentArea: 16 }) },
    });

    const data = bridge.getWidgetData();

    assert.equal(data.name, "Roborock test");
    assert.equal(data.state, "Cleaning");
    assert.equal(data.battery, 84);
    assert.equal(data.cleanMode, 2);
    assert.equal(data.currentRoom, "Kitchen");
    assert.deepEqual(data.areas, [{ areaId: 16, mapId: 0, segmentId: 16, name: "Kitchen" }]);

    bridge.status.dock_error_status = 39;
    assert.deepEqual(bridge.getWidgetData().warnings, ["dirtyWater"]);
    bridge.status.state = 100;
    assert.equal(bridge.getWidgetData().currentRoom, null);
});

test("reports the battery-adjusted charging state in the VIS widget", () => {
    const bridge = new RoborockMatterBridge({ config: { chargedBatteryThreshold: 95, chargingDockedStates: false } });
    const cases = [
        [{ state: 8, battery: 100 }, "Docked"],
        [{ state: 8, battery: 95 }, "Docked"],
        [{ state: 8, battery: 94 }, "Charging"],
        [{ state: 8, battery: null }, "Charging"],
        [{ state: 100, battery: 94 }, "Charging"],
        [{ state: 5, battery: 100 }, "Cleaning"],
    ];
    for (const [status, expected] of cases) {
        bridge.status = status;
        assert.equal(bridge.getWidgetData().state, expected);
    }
});

test("provides touch-selection map only for the robot's currently active floor", async () => {
    const bridge = Object.create(RoborockMatterBridge.prototype);
    const map = {
        width: 2,
        height: 2,
        pixels: Buffer.from([135, 7, 255, 143]),
        robot: null,
    };
    bridge.activeMapNumber = () => 0;
    bridge.fetchLiveMap = async () => map;

    const result = await bridge.getWidgetMap(0);
    assert.equal(result.mapId, 0);
    assert.match(result.image, /^data:image\/svg\+xml;base64,/);
    assert.deepEqual([...Buffer.from(result.segments, "base64")], [16, 255, 255, 17]);
    await assert.rejects(bridge.getWidgetMap(1), /currently active map/);
});

test("VIS cleaning mode actions accept supported modes only", async () => {
    const bridge = Object.create(RoborockMatterBridge.prototype);
    const selectedModes = [];
    Object.assign(bridge, {
        node: {},
        stopped: false,
        handleCleanMode: async mode => selectedModes.push(mode),
    });

    await bridge.handleWidgetCommand({ action: "mode", mode: 2 });
    assert.deepEqual(selectedModes, [2]);
    await assert.rejects(bridge.handleWidgetCommand({ action: "mode", mode: 99 }),
        /not available/);
});

test("VIS room cleaning validates areas and rejects selections across maps", async () => {
    const bridge = Object.create(RoborockMatterBridge.prototype);
    const starts = [];
    Object.assign(bridge, {
        node: {},
        stopped: false,
        areas: [
            { areaId: 16, mapId: 0, segmentId: 16 },
            { areaId: 17, mapId: 1, segmentId: 17 },
        ],
        runCleaningCommand: async command => command(),
        startRoomCleaning: async selection => starts.push(selection),
    });

    await bridge.handleWidgetCommand({ action: "start", areaIds: [16] });
    assert.equal(starts.length, 1);
    assert.deepEqual(starts[0], { mapId: 0, areaIds: [16], segmentIds: [16] });
    await assert.rejects(bridge.handleWidgetCommand({ action: "start", areaIds: [16, 17] }),
        /one map at a time/);
    await assert.rejects(bridge.handleWidgetCommand({ action: "start", areaIds: ["16"] }),
        /invalid/);
});

test("VIS validates cleaning cycles and requires direct room cleaning for multiple passes", async () => {
    const bridge = new RoborockMatterBridge({ config: {}, log: { warn() {} } });
    const starts = [];
    bridge.node = {};
    bridge.areas = [{ areaId: 16, mapId: 0, segmentId: 16 }];
    bridge.runCleaningCommand = async command => command();
    bridge.startRoomCleaning = async (...args) => starts.push(args);
    bridge.sendCommand = async command => starts.push(command);
    bridge.cloudClient = {};
    bridge.cloudDevice = {};

    await bridge.handleWidgetCommand({ action: "start", areaIds: [16], repeat: 3 });
    assert.equal(starts[0][2], 3);
    await bridge.handleWidgetCommand({ action: "start", areaIds: [16] });
    assert.equal(starts[1][2], 1);
    for (const repeat of [0, 4, 1.5, "2", null]) {
        await assert.rejects(bridge.handleWidgetCommand({ action: "start", areaIds: [16], repeat }), /between 1 and 3/);
    }
    await assert.rejects(bridge.handleWidgetCommand({ action: "start", areaIds: [], repeat: 2 }), /require selected rooms/);
    bridge.cloudClient = null;
    await assert.rejects(bridge.handleWidgetCommand({ action: "start", areaIds: [16], repeat: 2 }), /direct Roborock login/);
    assert.equal(starts.length, 2);
    await bridge.handleWidgetCommand({ action: "start", areaIds: [] });
    assert.equal(starts[2], "app_start");
});

test("uses the adapter configuration loaded after bridge construction", async () => {
    const adapter = { config: {} };
    const bridge = new RoborockMatterBridge(adapter);
    adapter.config = { loginMethod: "cloud", selectedDeviceId: "selected-vacuum" };
    let selectedDeviceId;
    bridge.startDirect = async () => {
        selectedDeviceId = bridge.config.selectedDeviceId;
    };

    await bridge.start();

    assert.equal(selectedDeviceId, "selected-vacuum");
});

test("starts in adapter mode with its initial status", async () => {
    const errors = [];
    const bridge = new RoborockMatterBridge({
        config: { loginMethod: "adapter", sourceInstance: "roborock.0", deviceId: "test" },
        subscribeForeignStatesAsync: async () => {},
        log: { error: message => errors.push(message), info() {} },
    });
    bridge.readStatus = async () => ({ state: 8 });
    bridge.loadAreas = async () => {};
    let started = false;
    bridge.createMatterNode = async () => {
        bridge.node = { start: async () => { started = true; }, close: async () => {} };
    };
    bridge.startMapRefreshTimer = () => {};
    await bridge.start();
    assert.equal(started, true);
    assert.deepEqual(errors, []);
});

test("reconciles temporary start from direct status updates", async () => {
    const bridge = new RoborockMatterBridge({ config: {}, log: { warn() {} } });
    bridge.status = { state: 8, battery: 100 };
    bridge.endpoint = { setStateOf: async () => {} };
    bridge.startDisplay();
    try {
        await bridge.onDirectStatus("test", "test", { battery: 99 });
        assert.ok(bridge.pendingStartDisplay);
        await bridge.onDirectStatus("test", "test", { state: 18 });
        assert.equal(bridge.pendingStartDisplay, null);
    } finally {
        bridge.clearStartDisplay();
    }
});

test("asks for a device selection rather than a DUID in direct login mode", async () => {
    const errors = [];
    const bridge = new RoborockMatterBridge({
        config: { loginMethod: "cloud" },
        log: { error: message => errors.push(message) },
    });

    await bridge.start();

    assert.deepEqual(errors, ["Select a Roborock device in the adapter settings."]);
});

test("reports when no Matter controller is currently connected", () => {
    const bridge = new RoborockMatterBridge({ config: {} });
    bridge.node = { state: { sessions: { sessions: {} } } };

    assert.equal(bridge.getMatterConnectionStatus(), "No Matter controller connected.");
});

test("updates the persisted Matter node label from the configured name", async () => {
    const bridge = new RoborockMatterBridge({ config: { deviceName: "  Staubsauger  " } });
    const updates = [];
    bridge.node = { set: async value => updates.push(value) };

    await bridge.syncConfiguredDeviceName();
    assert.deepEqual(updates, [{ basicInformation: { nodeLabel: "Staubsauger" } }]);
});

test("does not overwrite a controller's name when the configured name is blank", async () => {
    const bridge = new RoborockMatterBridge({ config: { deviceName: "  " } });
    bridge.status.name = "Roborock";
    bridge.node = { set: async () => assert.fail("unexpected label write") };

    assert.equal(bridge.deviceName("test"), "Roborock");
    await bridge.syncConfiguredDeviceName();
});

test("rejects configured names exceeding the Matter UTF-8 byte limit", async () => {
    const bridge = new RoborockMatterBridge({ config: { deviceName: "Ä".repeat(17) } });
    bridge.node = { set: async () => assert.fail("unexpected label write") };
    await assert.rejects(bridge.syncConfiguredDeviceName(), /32 UTF-8 bytes/);
});

test("encodes semantic adapter versions monotonically for Matter", () => {
    assert.equal(matterSoftwareVersion("0.4.1"), 4001);
    assert.ok(matterSoftwareVersion("0.5.0") > matterSoftwareVersion("0.4.999"));
    assert.throws(() => matterSoftwareVersion("0.4.1-beta"), /Invalid adapter version/);
    assert.throws(() => matterSoftwareVersion("0.1000.0"), /exceeds/);
});

test("reports the error state without inventing a robot error code", async () => {
    const bridge = new RoborockMatterBridge({ config: {} });
    const writes = [];
    bridge.endpoint = { setStateOf: async (behavior, state) => writes.push({ behavior, state }) };

    await bridge.updateMatterState({ state: 9, error_code: 0 });

    assert.equal(writes[0].state.operationalState, 3);
    assert.equal(writes[0].state.operationalError.errorStateId, OperationalState.ErrorState.NoError);
});

test("translates robot and dock errors while suppressing faults during a run", async () => {
    const bridge = new RoborockMatterBridge({ config: {} });
    const writes = [];
    bridge.endpoint = { setStateOf: async (_behavior, state) => writes.push(state) };
    const errorFor = async status => {
        writes.length = 0;
        await bridge.updateMatterState(status);
        return writes[0];
    };
    assert.equal((await errorFor({ state: 12, error_code: 7 })).operationalError.errorStateId, 65);
    assert.equal((await errorFor({ state: 8, dock_type: 3, dock_error_status: 38 })).operationalError.errorStateId, 68);
    assert.equal((await errorFor({ state: 8, dock_type: 3, dock_error_status: 39 })).operationalError.errorStateId, 74);
    assert.equal((await errorFor({ state: 8, dock_type: 3, dss: 4 })).operationalError.errorStateId, 68);
    assert.equal((await errorFor({ state: 8, dock_type: 3, dss: 16 })).operationalError.errorStateId, 74);
    assert.equal((await errorFor({ state: 8, dock_type: 3, dock_error_status: 0, water_shortage_status: 1 })).operationalError.errorStateId, 0);
    assert.equal((await errorFor({ state: 5, dock_error_status: 38 })).operationalError.errorStateId, 0);
    assert.equal((await errorFor({ state: 8, error_code: 2105 })).operationalError, undefined);
    bridge.selectedCleanMode = 0;
    assert.equal((await errorFor({ state: 8, dock_error_status: 38 })).operationalError.errorStateId, 0);
});

test("holds the clean mode during the return and dock activities", async () => {
    const bridge = new RoborockMatterBridge({ config: {} });
    const writes = [];
    bridge.endpoint = { setStateOf: async (_behavior, state) => writes.push(state) };
    await bridge.updateMatterState({ state: 5, fan_power: 105, water_box_mode: 203 });
    assert.equal(writes[2].currentMode, 1);
    writes.length = 0;
    await bridge.updateMatterState({ state: 6, fan_power: 102, water_box_mode: 203 });
    assert.equal(writes[2].currentMode, 1);
    writes.length = 0;
    await bridge.updateMatterState({ state: 23, fan_power: 102, water_box_mode: 203 });
    assert.equal(writes[2].currentMode, 1);
});

test("initializes the cleaning mode when the first status arrives after Matter starts", async () => {
    const bridge = new RoborockMatterBridge({ config: {} });
    const writes = [];
    bridge.endpoint = { setStateOf: async (_behavior, state) => writes.push(state) };
    await bridge.updateMatterState({});
    writes.length = 0;
    await bridge.updateMatterState({ state: 8, fan_power: 102, water_box_mode: 200 });
    assert.equal(writes[2].currentMode, 4);
});

test("holds a user-selected mode until the live robot status confirms it", async () => {
    const bridge = new RoborockMatterBridge({
        config: {},
        setForeignStateAsync: async () => {},
    });
    const writes = [];
    bridge.endpoint = { setStateOf: async (_behavior, state) => writes.push(state) };
    bridge.status = { state: 8, fan_power: 102, water_box_mode: 200 };
    await bridge.handleCleanMode(1);
    await bridge.updateMatterState({ state: 5, fan_power: 102, water_box_mode: 200 });
    assert.equal(writes[2].currentMode, 1);
    writes.length = 0;
    await bridge.updateMatterState({ state: 5, fan_power: 105, water_box_mode: 203 });
    assert.equal(writes[2].currentMode, 1);
    assert.equal(bridge.cleanModePendingUntil, 0);
    writes.length = 0;
    await bridge.updateMatterState({ state: 5, fan_power: 103, water_box_mode: 200 });
    assert.equal(writes[2].currentMode, 5);
});

test("reconciles an optimistic start using the robot state, not configured fallbacks", async () => {
    const bridge = new RoborockMatterBridge({
        config: { extendedOperationalStates: false, faultReporting: false },
    });
    bridge.startDisplay();
    try {
        await bridge.updateMatterState({ state: 23 }, { observedState: true });
        assert.ok(bridge.pendingStartDisplay);
        await bridge.updateMatterState({ state: 12 }, { observedState: true });
        assert.equal(bridge.pendingStartDisplay, null);
    } finally {
        bridge.clearStartDisplay();
    }
});

test("retains the last state before endpoint startup and the run across dock activities", async () => {
    const bridge = new RoborockMatterBridge({ config: {} });
    await bridge.updateMatterState({ state: 5 });
    const writes = [];
    bridge.endpoint = { setStateOf: async (behavior, state) => writes.push(state) };

    await bridge.updateMatterState({ state: 33 });
    assert.equal(writes[0].operationalState, 1);
    assert.equal(writes[1].currentMode, MatterRunMode.CLEANING);
    writes.length = 0;
    await bridge.updateMatterState({ state: 23 });
    assert.equal(writes[0].operationalState, 68);
    assert.equal(writes[1].currentMode, MatterRunMode.CLEANING);
    writes.length = 0;
    await bridge.updateMatterState({ state: 100, battery: 100 });
    assert.equal(writes[0].operationalState, 66);
    assert.equal(writes[1].currentMode, MatterRunMode.IDLE);
    writes.length = 0;
    await bridge.updateMatterState({ state: 22 });
    assert.equal(writes[1].currentMode, MatterRunMode.IDLE);
});

test("temporarily reports cleaning after a start until the robot confirms it", async () => {
    const bridge = new RoborockMatterBridge({ config: {}, log: { warn() {} } });
    const writes = [];
    bridge.status = { state: 8, battery: 100, charge_status: 1 };
    bridge.endpoint = {
        stateOf: () => ({ selectedAreas: [] }),
        setStateOf: async (_behavior, state) => writes.push(state),
    };
    bridge.sendCommand = async () => {};
    try {
        await bridge.handleRunMode(MatterRunMode.CLEANING);
        await new Promise(resolve => setImmediate(resolve));
        assert.equal(writes[0].operationalState, 1);
        assert.equal(writes[1].currentMode, MatterRunMode.CLEANING);
        await bridge.updateMatterState(bridge.status, { observedState: true });
        assert.ok(bridge.pendingStartDisplay);
        bridge.status = { state: 18, battery: 100 };
        await bridge.updateMatterState(bridge.status, { observedState: true });
        assert.equal(bridge.pendingStartDisplay, null);
        assert.equal(writes.at(-4).operationalState, 1);
    } finally {
        bridge.clearStartDisplay();
    }
});

test("withdraws the temporary start indication for an error or contradictory states", async () => {
    const bridge = new RoborockMatterBridge({ config: {}, log: { warn() {} } });
    const writes = [];
    bridge.status = { state: 8, battery: 100 };
    bridge.endpoint = { setStateOf: async (_behavior, state) => writes.push(state) };
    try {
        bridge.startDisplay();
        await bridge.updateMatterState({ state: 12, error_code: 7 }, { observedState: true });
        assert.equal(bridge.pendingStartDisplay, null);
        assert.equal(writes[0].operationalState, 3);
        writes.length = 0;
        bridge.startDisplay();
        await bridge.updateMatterState({ state: 3 }, { observedState: true });
        assert.equal(writes[0].operationalState, 1);
        await bridge.updateMatterState({ state: 3 }, { observedState: true });
        assert.equal(bridge.pendingStartDisplay, null);
        assert.equal(writes[4].operationalState, 0);
    } finally {
        bridge.clearStartDisplay();
    }
});

test("does not display a start when the command fails", async () => {
    const bridge = new RoborockMatterBridge({ config: {}, log: { warn() {} } });
    bridge.status = { state: 100 };
    bridge.endpoint = { stateOf: () => ({ selectedAreas: [] }) };
    bridge.sendCommand = async () => { throw new Error("rejected"); };
    await assert.rejects(bridge.handleRunMode(MatterRunMode.CLEANING), /rejected/);
    assert.equal(bridge.pendingStartDisplay, null);
});

test("restores the reported state when temporary start indication expires", async t => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const bridge = new RoborockMatterBridge({ config: {}, log: { warn() {} } });
    const writes = [];
    bridge.status = { state: 100, battery: 100 };
    bridge.endpoint = { setStateOf: async (_behavior, state) => writes.push(state) };
    bridge.startDisplay();
    t.mock.timers.tick(120_000);
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(bridge.pendingStartDisplay, null);
    assert.equal(writes[0].operationalState, 66);
});

test("logs changed status diagnostics only when debug mode is enabled", async () => {
    const messages = [];
    const bridge = new RoborockMatterBridge({
        config: { debugMode: true, password: "must-not-be-logged" },
        log: { info: message => messages.push(message) },
    });

    await bridge.updateMatterState({
        state: 5, error_code: 0, battery: 84, charge_status: 0, in_cleaning: 0, cleaning_info: { room: 16 },
    });
    await bridge.updateMatterState({
        state: 5, error_code: 0, battery: 84, charge_status: 0, in_cleaning: 0, cleaning_info: { room: 16 },
    });
    await bridge.updateMatterState({ state: 6, error_code: 0, battery: 83, charge_status: 0, in_cleaning: 0 });

    assert.equal(messages.length, 2);
    assert.match(messages[0], /^\[Diagnostics\]/);
    assert.match(messages[0], /"matterOperationalState":1/);
    assert.match(messages[0], /"matterOperationalStateName":"RUNNING"/);
    assert.match(messages[0], /"roborockBatteryPercent":84/);
    assert.match(messages[0], /"roborockChargeStatus":0/);
    assert.match(messages[0], /"roborockChargeStatusLabel":"NotCharging"/);
    assert.match(messages[0], /"batPercent":84/);
    assert.match(messages[0], /"batChargeStateLabel":"IsNotCharging"/);
    assert.match(messages[0], /"cleaning_info":\{"room":16\}/);
    assert.match(messages[1], /"state":6/);
    assert.ok(messages.every(message => !message.includes("must-not-be-logged")));
});

test("logs Matter command translations and the selected Roborock mode", async () => {
    const messages = [];
    const sent = [];
    const bridge = new RoborockMatterBridge({
        config: { debugMode: true },
        log: { info: message => messages.push(message) },
    });
    bridge.cloudDevice = { duid: "test" };
    bridge.cloudClient = {
        sendRequest: async (_device, method, params) => sent.push([method, params]),
    };

    await bridge.handleRunMode(MatterRunMode.IDLE);
    await bridge.handleCleanMode(0);

    assert.match(messages[0], /Matter command translated to Roborock/);
    assert.ok(messages[0].includes('"matterCommand":"RVC RunMode.ChangeToMode(Idle)"'));
    assert.match(messages[0], /"method":"app_stop"/);
    assert.ok(messages[1].includes('"matterCommand":"RVC CleanMode.ChangeToMode(Vacuum)"'));
    assert.deepEqual(sent, [
        ["app_stop", []],
        ["set_custom_mode", [102]],
        ["set_water_box_custom_mode", [200]],
        ["set_mop_mode", [300]],
    ]);
});

test("does not log status diagnostics when debug mode is disabled", async () => {
    const messages = [];
    const bridge = new RoborockMatterBridge({
        config: { debugMode: false },
        log: { info: message => messages.push(message) },
    });

    await bridge.updateMatterState({ state: 5 });
    assert.deepEqual(messages, []);
});

test("status updates do not reset room progress without evidence", async () => {
    const bridge = new RoborockMatterBridge({ config: {} });
    bridge.areas = [{ areaId: 16 }];
    const writes = [];
    bridge.endpoint = { setStateOf: async (behavior, state) => writes.push(state) };

    await bridge.updateMatterState({ state: 6, battery: 70 });

    assert.equal(writes.some(state => "progress" in state || "currentArea" in state), false);
});

test("refuses a selection across maps without modifying the existing selection", () => {
    const state = {
        supportedAreas: [{ areaId: 16, mapId: 0 }, { areaId: 17, mapId: 1 }],
        selectedAreas: [16],
    };
    const result = RoborockServiceAreaServer.prototype.selectAreas.call({ state }, { newAreas: [16, 17] });
    assert.equal(result.status, ServiceArea.SelectAreasStatus.InvalidSet);
    assert.deepEqual(state.selectedAreas, [16]);
});

test("accepts rooms on one map and delegates unknown rooms to Matter validation", () => {
    const state = {
        supportedAreas: [{ areaId: 16, mapId: 0 }, { areaId: 17, mapId: 0 }],
        selectedAreas: [],
    };
    const server = Object.create(RoborockServiceAreaServer.prototype);
    Object.defineProperty(server, "state", { value: state });
    assert.equal(server.selectAreas({ newAreas: [16, 17] }).status, ServiceArea.SelectAreasStatus.Success);
    assert.deepEqual(state.selectedAreas, [16, 17]);
    assert.equal(server.selectAreas({ newAreas: [16, 99] }).status, ServiceArea.SelectAreasStatus.UnsupportedArea);
    assert.deepEqual(state.selectedAreas, [16, 17]);
});

test("does not start whole-home cleaning when a selected room is unknown", async () => {
    const warnings = [];
    const bridge = new RoborockMatterBridge({ log: { warn: message => warnings.push(message) } });
    bridge.areas = [{ areaId: 16, mapId: 0, segmentId: 16 }];
    bridge.endpoint = { stateOf: () => ({ selectedAreas: [99] }) };
    let command;
    bridge.sendCommand = async value => { command = value; };
    await assert.rejects(bridge.handleRunMode(MatterRunMode.CLEANING), /no longer available/);
    assert.equal(command, undefined);
    assert.match(warnings[0], /no longer available/);
});

function directMapBridge() {
    const calls = [];
    let activeMap = 0;
    let robotState = 8;
    let inCleaning = 0;
    let restoreState = "";
    const bridge = new RoborockMatterBridge({
        config: {},
        log: { warn() {}, info() {} },
        getStateAsync: async () => ({ val: restoreState }),
        setStateAsync: async (_id, state) => { restoreState = state.val; },
    });
    bridge.cloudDevice = { duid: "test" };
    bridge.cloudClient = {
        homeData: { rooms: [{ id: 101, name: "Küche" }, { id: 102, name: "Bad" }] },
        async request(_device, method, params) {
            calls.push([method, params]);
            if (method === "get_status") return [{ state: robotState, map_status: activeMap << 2, in_cleaning: inCleaning }];
            if (method === "get_multi_maps_list") return [{ map_info: [
                { mapFlag: 0, name: "Erdgeschoss" }, { mapFlag: 1, name: "Obergeschoss" },
            ] }];
            if (method === "load_multi_map") { activeMap = params[0]; return ["ok"]; }
            if (method === "get_room_mapping") return activeMap === 0 ? [[16, 101]] : [[16, 102]];
            if (method === "app_segment_clean") return ["ok"];
            throw new Error(`Unexpected request: ${method}`);
        },
    };
    return {
        bridge, calls, setState: value => { robotState = value; }, setInCleaning: value => { inCleaning = value; },
        activeMap: () => activeMap,
        restoreState: () => restoreState,
    };
}

test("loads confirmed rooms for each map and restores the original map", async () => {
    const { bridge, calls, activeMap } = directMapBridge();
    await bridge.loadDirectAreas();
    assert.deepEqual(bridge.maps, [{ mapId: 0, name: "Erdgeschoss" }, { mapId: 1, name: "Obergeschoss" }]);
    assert.deepEqual(bridge.areas.map(area => [area.mapId, area.segmentId, area.name]), [
        [0, 16, "Küche"], [1, 16, "Bad"],
    ]);
    assert.deepEqual(calls.filter(([method]) => method === "load_multi_map").map(([, args]) => args), [[1], [0]]);
    assert.equal(activeMap(), 0);
    await bridge.startRoomCleaning({ mapId: 1, segmentIds: [16] });
    assert.equal(activeMap(), 1);
    assert.deepEqual(calls.at(-1), ["app_segment_clean", [{ segments: [16], repeat: 1 }]]);
});

test("sends multiple selected segments as one room-cleaning request", async () => {
    const { bridge, calls } = directMapBridge();
    await bridge.startRoomCleaning({ mapId: 0, segmentIds: [16, 18] });
    assert.deepEqual(calls.at(-1), ["app_segment_clean", [{ segments: [16, 18], repeat: 1 }]]);
});

test("sends the selected number of cleaning passes to Roborock", async () => {
    const { bridge, calls } = directMapBridge();
    for (const repeat of [1, 2, 3]) {
        await bridge.startRoomCleaning({ mapId: 0, segmentIds: [16, 18] }, "VIS widget room cleaning", repeat);
        assert.deepEqual(calls.at(-1), ["app_segment_clean", [{ segments: [16, 18], repeat }]]);
    }
});

test("never switches maps or publishes guessed rooms while the robot is busy", async () => {
    const { bridge, calls, setState } = directMapBridge();
    setState(5);
    await assert.rejects(bridge.loadDirectAreas(), /busy/);
    await assert.rejects(bridge.startRoomCleaning({ mapId: 1, segmentIds: [16] }), /busy/);
    assert.deepEqual(bridge.areas, []);
    assert.ok(!calls.some(([method]) => method === "load_multi_map" || method === "app_segment_clean"));
});

test("starts the selected rooms again when resume is requested at the dock", async () => {
    for (const state of [8, 100]) {
        const { bridge, calls, setState } = directMapBridge();
        await bridge.loadDirectAreas();
        setState(state);
        bridge.status.state = state;
        bridge.endpoint = { stateOf: () => ({ selectedAreas: [1_000_016] }) };
        await bridge.resumeCleaning();
        assert.deepEqual(calls.at(-1), ["app_segment_clean", [{ segments: [16], repeat: 1 }]]);
    }
});

test("starts whole-home cleaning when resume is requested at the dock without selected rooms", async () => {
    const bridge = new RoborockMatterBridge({ log: { warn() {} } });
    bridge.status.state = 100;
    bridge.status.in_cleaning = 0;
    bridge.endpoint = { stateOf: () => ({ selectedAreas: [] }) };
    const commands = [];
    bridge.sendCommand = async command => { commands.push(command); };
    await bridge.resumeCleaning();
    assert.deepEqual(commands, ["app_start"]);
});

test("resumes a paused room cleaning without starting a new run", async () => {
    const bridge = new RoborockMatterBridge({ log: { warn() {} } });
    bridge.status.state = 10;
    bridge.areas = [{ areaId: 16, mapId: 0, segmentId: 16 }];
    bridge.endpoint = { stateOf: () => ({ selectedAreas: [16] }) };
    const commands = [];
    bridge.sendCommand = async command => { commands.push(command); };
    await bridge.resumeCleaning();
    assert.deepEqual(commands, ["resume_segment_clean"]);
});

test("does not start different rooms when the selected room is unavailable at the dock", async () => {
    const bridge = new RoborockMatterBridge({ log: { warn() {} } });
    bridge.status.state = 100;
    bridge.status.in_cleaning = 0;
    bridge.endpoint = { stateOf: () => ({ selectedAreas: [16] }) };
    bridge.sendCommand = async () => assert.fail("unexpected cleaning command");
    await assert.rejects(bridge.resumeCleaning(), /no longer available/);
});

test("resumes an unfinished room clean while charging instead of starting a new run", async () => {
    const { bridge, setInCleaning } = directMapBridge();
    await bridge.loadDirectAreas();
    setInCleaning(3);
    bridge.status.state = 8;
    bridge.endpoint = { stateOf: () => ({ selectedAreas: [16] }) };
    const commands = [];
    bridge.sendCommand = async command => { commands.push(command); };
    await bridge.resumeCleaning();
    assert.deepEqual(commands, ["resume_segment_clean"]);
});

test("does not start a new room clean based on a stale task status", async () => {
    const { bridge, setInCleaning } = directMapBridge();
    await bridge.loadDirectAreas();
    setInCleaning(undefined);
    bridge.status.state = 8;
    bridge.status.in_cleaning = 0;
    bridge.endpoint = { stateOf: () => ({ selectedAreas: [16] }) };
    const commands = [];
    bridge.sendCommand = async command => { commands.push(command); };
    await bridge.resumeCleaning();
    assert.deepEqual(commands, ["resume_segment_clean"]);
});

test("restores the original map and keeps available rooms if another map fails at startup", async () => {
    const { bridge, activeMap } = directMapBridge();
    const request = bridge.cloudClient.request;
    bridge.cloudClient.request = async (...args) => {
        if (args[1] === "get_room_mapping" && activeMap() === 1) throw new Error("no reply");
        return request(...args);
    };
    await bridge.loadDirectAreas();
    assert.equal(activeMap(), 0);
    assert.deepEqual(bridge.areas.map(area => area.name), ["Küche"]);
    assert.deepEqual(bridge.maps.map(map => map.mapId), [0]);
});

test("reports an unavailable room list when every startup map fails", async () => {
    const { bridge } = directMapBridge();
    const warnings = [];
    bridge.adapter.log.warn = message => warnings.push(message);
    const request = bridge.cloudClient.request;
    bridge.cloudClient.request = async (...args) => {
        if (args[1] === "get_room_mapping") throw new Error("no reply");
        return request(...args);
    };
    await bridge.loadDirectAreas();
    assert.deepEqual(bridge.areas, []);
    assert.match(warnings.at(-1), /No Roborock rooms were loaded/);
});

test("refreshes other maps while preserving a failed map and restoring the original", async () => {
    const { bridge, activeMap } = directMapBridge();
    await bridge.loadDirectAreas();
    bridge.cloudClient.homeData.rooms = [{ id: 101, name: "Esszimmer" }];
    const request = bridge.cloudClient.request;
    bridge.cloudClient.request = async (...args) => {
        if (args[1] === "get_room_mapping" && activeMap() === 1) throw new Error("no reply");
        return request(...args);
    };

    const result = await bridge.fetchDirectAreas({ allowPartial: true });

    assert.deepEqual(result.areas.map(area => area.name), ["Esszimmer", "Bad"]);
    assert.equal(activeMap(), 0);
});

test("keeps a known room name when cloud home data omits it", async () => {
    const { bridge } = directMapBridge();
    await bridge.loadDirectAreas();
    bridge.cloudClient.homeData.rooms = [];
    const result = await bridge.fetchDirectAreas({ allowPartial: true });
    assert.deepEqual(result.areas.map(area => area.name), ["Küche", "Bad"]);
});

test("rejects cleaning during a refresh and retries missing maps when idle", async () => {
    const { bridge, setState } = directMapBridge();
    bridge.endpoint = {};
    bridge.adapter.log.info = () => {};
    let release;
    bridge.cloudClient.loadHomeData = () => new Promise(resolve => { release = resolve; });
    let published;
    bridge.publishAreas = async result => { published = result; };

    setState(5);
    await bridge.refreshAreas();
    assert.equal(published, undefined);
    setState(8);
    const refresh = bridge.refreshAreas();
    await new Promise(resolve => setImmediate(resolve));
    await assert.rejects(bridge.handleRunMode(MatterRunMode.CLEANING), /map update/);
    await assert.rejects(bridge.resumeCleaning(), /map update/);
    assert.equal(bridge.refreshAreas(), refresh);
    release();
    await refresh;
    assert.equal(published.areas.length, 2);
});

test("refreshes adapter room objects only while idle and retains rooms on empty results", async () => {
    let objects = {
        "roborock.0.Devices.test.floors.0.16": { type: "state", common: { type: "boolean", name: "Kitchen" } },
    };
    const warnings = [];
    const bridge = new RoborockMatterBridge({
        log: { warn: message => warnings.push(message), info() {} },
        getForeignObjectsAsync: async (_pattern, type) => type === "state" ? objects : {},
    });
    bridge.deviceRoot = "roborock.0.Devices.test";
    bridge.endpoint = {};
    bridge.status.state = 5;
    let latest;
    bridge.publishAreas = async result => { latest = result; bridge.areas = result.areas; };
    await bridge.refreshAreas();
    assert.equal(latest, undefined);
    bridge.status.state = 8;
    await bridge.refreshAreas();
    assert.equal(latest.areas[0].name, "Kitchen");
    objects = {};
    await bridge.refreshAreas();
    assert.equal(bridge.areas[0].name, "Kitchen");
    assert.match(warnings[0], /returned no rooms/);
});

test("blocks cleaning until a failed original-map restoration succeeds", async () => {
    const { bridge, activeMap, restoreState } = directMapBridge();
    bridge.endpoint = { stateOf: () => ({ selectedAreas: [] }) };
    const request = bridge.cloudClient.request;
    bridge.cloudClient.request = async (...args) => {
        if (args[1] === "load_multi_map" && args[2][0] === 0) throw new Error("cannot restore");
        return request(...args);
    };
    await assert.rejects(bridge.fetchDirectAreas(), /Could not restore/);
    assert.equal(activeMap(), 1);
    assert.equal(bridge.restoreMapId, 0);
    assert.equal(JSON.parse(restoreState()).devices.test.mapId, 0);
    bridge.restoreMapId = null;
    await bridge.loadPendingMapRestores();
    assert.equal(bridge.restoreMapId, 0);
    await assert.rejects(bridge.handleRunMode(MatterRunMode.CLEANING), /until map 0 is restored/);
    await assert.rejects(bridge.fetchDirectAreas(), /Waiting for the previous map switch/);
    bridge.cloudClient.request = request;
    bridge.restoreNotBefore = 0;
    await bridge.fetchDirectAreas();
    assert.equal(activeMap(), 0);
    assert.equal(bridge.restoreMapId, null);
    assert.deepEqual(JSON.parse(restoreState()).devices, {});
});

test("does not switch maps if the pending restoration cannot be stored", async () => {
    const { bridge, activeMap } = directMapBridge();
    bridge.adapter.setStateAsync = async () => { throw new Error("storage unavailable"); };
    await assert.rejects(bridge.fetchDirectAreas(), /storage unavailable/);
    assert.equal(activeMap(), 0);
});

test("does not switch away from an active map absent from the returned map list", async () => {
    const { bridge, calls, activeMap } = directMapBridge();
    const request = bridge.cloudClient.request;
    bridge.cloudClient.request = async (...args) => args[1] === "get_multi_maps_list"
        ? [{ map_info: [{ mapFlag: 1, name: "Other" }] }]
        : request(...args);
    await assert.rejects(bridge.fetchDirectAreas(), /active map 0 is missing/);
    assert.equal(activeMap(), 0);
    assert.ok(!calls.some(([method]) => method === "load_multi_map"));
});

test("keeps the restoration lock after an unconfirmed map switch", async () => {
    const { bridge, activeMap, restoreState } = directMapBridge();
    const request = bridge.cloudClient.request;
    bridge.cloudClient.request = async (...args) => {
        if (args[1] === "load_multi_map" && args[2][0] === 1) throw new Error("request timed out");
        return request(...args);
    };
    await assert.rejects(bridge.fetchDirectAreas({ allowPartial: true }), /timed out/);
    assert.equal(activeMap(), 0);
    assert.equal(bridge.restoreMapId, 0);
    assert.equal(JSON.parse(restoreState()).devices.test.mapId, 0);
    await assert.rejects(bridge.fetchDirectAreas(), /Waiting for the previous map switch/);
});

test("keeps pending restorations isolated by device and rejects corrupt data", async () => {
    const { bridge, restoreState } = directMapBridge();
    bridge.adapter.getStateAsync = async () => ({ val: JSON.stringify({ version: 1, devices: { another: { mapId: 2, notBefore: 0 } } }) });
    await bridge.loadPendingMapRestores();
    assert.equal(bridge.restoreMapId, null);
    await bridge.setPendingMapRestore(0);
    assert.equal(JSON.parse(restoreState()).devices.another.mapId, 2);
    assert.equal(JSON.parse(restoreState()).devices.test.mapId, 0);
    bridge.adapter.getStateAsync = async () => ({ val: '{"version":1,"devices":{"test":-1}}' });
    await assert.rejects(bridge.loadPendingMapRestores(), /invalid/);
});

test("restores the original map before shutdown completes", async () => {
    const { bridge, activeMap } = directMapBridge();
    bridge.endpoint = {};
    bridge.cloudClient.loadHomeData = async () => {};
    bridge.cloudClient.stop = async () => {};
    const request = bridge.cloudClient.request;
    let release;
    let started;
    const requestStarted = new Promise(resolve => { started = resolve; });
    bridge.cloudClient.request = async (...args) => {
        if (args[1] === "get_room_mapping" && activeMap() === 1) {
            started();
            await new Promise(resolve => { release = resolve; });
        }
        return request(...args);
    };
    const refresh = bridge.refreshAreas();
    await requestStarted;
    const stop = bridge.stop();
    release();
    await stop;
    await refresh;
    assert.equal(activeMap(), 0);
    assert.equal(bridge.mapRefreshPromise, null);
});

test("updates a real Matter ServiceArea and protects a removed selected room", async () => {
    const environment = new Environment("room-refresh-test");
    const crypto = MockCrypto(3);
    environment.set(Crypto, crypto);
    environment.set(Entropy, crypto);
    environment.set(Network, new NetworkSimulator().addHost(128));
    new MockStorageService(environment);
    const node = await ServerNode.create({ id: "room-refresh-test", environment });
    try {
        const endpoint = await node.add(OnOffLightDevice.with(RoborockServiceAreaServer), {
            id: "robot",
            serviceArea: { supportedAreas: [], supportedMaps: [], selectedAreas: [], currentArea: null, progress: [] },
        });
        const bridge = new RoborockMatterBridge({ log: { warn() {} } });
        bridge.endpoint = endpoint;
        const maps = [{ mapId: 0, name: "Floor" }];
        const oldRoom = { areaId: 16, mapId: 0, segmentId: 16, roomId: "101", name: "Kitchen" };
        const newRoom = { areaId: 17, mapId: 0, segmentId: 17, roomId: "102", name: "Bath" };
        await bridge.publishAreas({ maps, areas: [oldRoom] });
        assert.deepEqual(
            JSON.parse(JSON.stringify(endpoint.stateOf(RoborockServiceAreaServer).supportedAreas)),
            getMatterAreasAndMaps([oldRoom], maps).supportedAreas,
        );
        await endpoint.act(agent => agent.get(RoborockServiceAreaServer).selectAreas({ newAreas: [16] }));

        const secondMap = { mapId: 1, name: "Upstairs" };
        const upstairs = { areaId: 1_000_017, mapId: 1, segmentId: 17, roomId: "103", name: "Study" };
        await bridge.publishAreas({ maps: [maps[0], secondMap], areas: [oldRoom, upstairs] });
        assert.deepEqual([...endpoint.stateOf(RoborockServiceAreaServer).supportedMaps].map(map => map.name), ["Floor", "Upstairs"]);

        await bridge.publishAreas({ maps, areas: [newRoom] });
        assert.deepEqual([...endpoint.stateOf(RoborockServiceAreaServer).selectedAreas], [16]);
        assert.deepEqual(endpoint.stateOf(RoborockServiceAreaServer).supportedAreas.map(area => area.areaId), [17, 16]);
        await assert.rejects(bridge.handleRunMode(MatterRunMode.CLEANING), /no longer available/);

        await endpoint.act(agent => agent.get(RoborockServiceAreaServer).selectAreas({ newAreas: [] }));
        assert.equal(endpoint.stateOf(RoborockServiceAreaServer).progress.length, 0);
        await bridge.publishAreas({ maps, areas: [newRoom] });
        assert.deepEqual(endpoint.stateOf(RoborockServiceAreaServer).supportedAreas.map(area => area.areaId), [17]);
    } finally {
        await node.close();
    }
});

test("starts the vacuum endpoint without rooms and publishes rooms later", async () => {
    const environment = new Environment("empty-vacuum-test");
    const crypto = MockCrypto(4);
    environment.set(Crypto, crypto);
    environment.set(Entropy, crypto);
    environment.set(Network, new NetworkSimulator().addHost(129));
    new MockStorageService(environment);
    const createNode = ServerNode.create;
    ServerNode.create = function (options) {
        return createNode.call(this, { ...options, environment });
    };
    const bridge = new RoborockMatterBridge({
        config: { passcode: 20202021, discriminator: 3840 },
        log: { warn() {} },
    });
    try {
        await bridge.createMatterNode("test");
        await bridge.node.start();
        const state = bridge.endpoint.stateOf(RoborockServiceAreaServer);
        assert.equal(state.supportedAreas.length, 0);
        await bridge.publishAreas({
            maps: [{ mapId: 0, name: "Floor" }],
            areas: [{ areaId: 16, mapId: 0, segmentId: 16, name: "Kitchen" }],
        });
        assert.equal(state.supportedAreas[0].areaInfo.locationInfo.locationName, "Kitchen");
        await bridge.endpoint.act(agent => agent.get(RoborockServiceAreaServer).selectAreas({ newAreas: [16] }));
        const calls = [];
        bridge.cloudDevice = { duid: "test" };
        bridge.cloudClient = {
            request: async (_device, method, params) => {
                calls.push([method, params]);
                return method === "get_status"
                    ? [{ state: 100, map_status: 0, in_cleaning: 0, battery: 100 }]
                    : ["ok"];
            },
        };
        bridge.status = { state: 100, battery: 100, in_cleaning: 0 };
        await bridge.updateMatterState(bridge.status);
        const response = await bridge.endpoint.act(agent => agent.get(RoborockOperationalStateServer).resume());
        assert.equal(response.commandResponseState.errorStateId, OperationalState.ErrorState.NoError);
        assert.deepEqual(calls.at(-1), ["app_segment_clean", [{ segments: [16], repeat: 1 }]]);
        await new Promise(resolve => setImmediate(resolve));
        assert.equal(bridge.endpoint.stateOf(RoborockOperationalStateServer).operationalState, 1);
        assert.equal(bridge.endpoint.stateOf(RoborockRunModeServer).currentMode, MatterRunMode.CLEANING);
        await bridge.updateMatterState({ state: 5, error_code: 38 }, { observedState: true });
        assert.equal(bridge.endpoint.stateOf(RoborockOperationalStateServer).operationalState, 1);
        assert.equal(bridge.endpoint.stateOf(RoborockRunModeServer).currentMode, MatterRunMode.CLEANING);
        await bridge.updateMatterState({ state: 23, error_code: 0 });
        assert.equal(bridge.endpoint.stateOf(RoborockOperationalStateServer).operationalState, 68);
        assert.equal(bridge.endpoint.stateOf(RoborockRunModeServer).currentMode, MatterRunMode.CLEANING);
        await bridge.updateMatterState({ state: 12, error_code: 7 });
        assert.equal(bridge.endpoint.stateOf(RoborockOperationalStateServer).operationalState, 3);
        assert.equal(bridge.endpoint.stateOf(RoborockRunModeServer).currentMode, MatterRunMode.CLEANING);
        await bridge.updateMatterState({ state: 5, error_code: 0 });
        assert.equal(bridge.endpoint.stateOf(RoborockOperationalStateServer).operationalState, 1);
        await bridge.updateMatterState({ state: 100, battery: 100, error_code: 0, dock_error_status: 38 });
        assert.equal(bridge.endpoint.stateOf(RoborockOperationalStateServer).operationalState, 3);
        assert.equal(bridge.endpoint.stateOf(RoborockOperationalStateServer).operationalError.errorStateId, 68);
        await bridge.updateMatterState({ state: 100, battery: 100, error_code: 0, dock_error_status: 38 });
        assert.equal(bridge.endpoint.stateOf(RoborockOperationalStateServer).operationalError.errorStateId, 68);
        await bridge.updateMatterState({ state: 100, battery: 100, error_code: 2105 });
        assert.equal(bridge.endpoint.stateOf(RoborockOperationalStateServer).operationalState, 3);
        assert.equal(bridge.endpoint.stateOf(RoborockOperationalStateServer).operationalError.errorStateId, 68);
        await bridge.updateMatterState({ state: 100, battery: 100, error_code: 0, dock_error_status: 0 });
        assert.equal(bridge.endpoint.stateOf(RoborockOperationalStateServer).operationalState, 66);
        assert.equal(bridge.endpoint.stateOf(RoborockOperationalStateServer).operationalError.errorStateId, 0);
    } finally {
        ServerNode.create = createNode;
        await bridge.node?.close();
    }
});

test("starts a real Matter endpoint with optional operational states disabled", async () => {
    const environment = new Environment("basic-vacuum-test");
    const crypto = MockCrypto(5);
    environment.set(Crypto, crypto);
    environment.set(Entropy, crypto);
    environment.set(Network, new NetworkSimulator().addHost(130));
    new MockStorageService(environment);
    const createNode = ServerNode.create;
    ServerNode.create = function (options) {
        return createNode.call(this, { ...options, environment });
    };
    const bridge = new RoborockMatterBridge({
        config: {
            passcode: 20202021,
            discriminator: 3840,
            extendedOperationalStates: false,
            chargingDockedStates: false,
            faultReporting: false,
            faultAttribute: false,
        },
        log: { warn() {} },
    });
    try {
        bridge.status = { state: 8, battery: 95 };
        await bridge.createMatterNode("test");
        await bridge.node.start();
        await bridge.updateMatterState({ state: 6 });
        assert.equal(bridge.endpoint.stateOf(RoborockOperationalStateServer).operationalState, 0);
        await bridge.updateMatterState({ state: 23 });
        assert.equal(bridge.endpoint.stateOf(RoborockOperationalStateServer).operationalState, 1);
        await bridge.updateMatterState({ state: 12, error_code: 7 });
        assert.equal(bridge.endpoint.stateOf(RoborockOperationalStateServer).operationalState, 0);
        await bridge.updateMatterState({ state: 8, dock_error_status: 38 });
        assert.equal(bridge.endpoint.stateOf(RoborockOperationalStateServer).operationalState, 0);
        assert.equal(bridge.endpoint.stateOf(RoborockOperationalStateServer).operationalError.errorStateId, 0);
    } finally {
        ServerNode.create = createNode;
        await bridge.node?.close();
    }
});

function singleRoomMap() {
    const map = Buffer.alloc(65);
    map.write("rr");
    map.writeUInt16LE(20, 2);
    map.writeUInt32LE(map.length, 4);
    map.writeUInt16LE(2, 20);
    map.writeUInt16LE(28, 22);
    map.writeUInt32LE(1, 24);
    map.writeInt32LE(1, 40);
    map.writeInt32LE(1, 44);
    map[48] = (16 << 3) | 7;
    map.writeUInt16LE(8, 49);
    map.writeUInt16LE(8, 51);
    map.writeUInt32LE(8, 53);
    return map;
}

test("retries a transient map response and then uses the returned map", async () => {
    const bridge = new RoborockMatterBridge({ config: {} });
    bridge.status = { state: 5, map_status: 0 };
    bridge.cloudDevice = { duid: "test" };
    let attempts = 0;
    bridge.cloudClient = { request: async () => ++attempts === 1 ? ["retry"] : singleRoomMap() };
    const map = await bridge.fetchLiveMap();
    assert.equal(attempts, 2);
    assert.equal(map.robot.segmentId, 16);
});

test("limits map retry responses and gives an actionable error", async () => {
    const bridge = new RoborockMatterBridge({ config: {} });
    bridge.status = { state: 5, map_status: 0 };
    bridge.cloudDevice = { duid: "test" };
    let attempts = 0;
    bridge.cloudClient = { request: async () => { attempts++; return ["retry"]; } };
    await assert.rejects(bridge.fetchLiveMap(), /retry three times.*network connection/);
    assert.equal(attempts, 3);
    assert.match(bridge.getLiveMapStatus(), /retry three times/);
});

test("stops map retries when the active map changes", async () => {
    const bridge = new RoborockMatterBridge({ config: {} });
    bridge.status = { state: 5, map_status: 0 };
    bridge.cloudDevice = { duid: "test" };
    let attempts = 0;
    bridge.cloudClient = { request: async () => {
        attempts++;
        bridge.status.map_status = 4;
        return ["retry"];
    } };
    await assert.rejects(bridge.fetchLiveMap(), /active map changed/);
    assert.equal(attempts, 1);
});

test("does not retry unrelated invalid map responses", async () => {
    const bridge = new RoborockMatterBridge({ config: {} });
    bridge.status = { state: 5, map_status: 0 };
    bridge.cloudDevice = { duid: "test" };
    let attempts = 0;
    bridge.cloudClient = { request: async () => { attempts++; return ["not-a-map"]; } };
    await assert.rejects(bridge.fetchLiveMap(), /Invalid Roborock map header/);
    assert.equal(attempts, 1);
});

test("publishes only the live robot segment on the current map", async () => {
    const environment = new Environment("live-map-test");
    const crypto = MockCrypto(6);
    environment.set(Crypto, crypto);
    environment.set(Entropy, crypto);
    environment.set(Network, new NetworkSimulator().addHost(131));
    new MockStorageService(environment);
    const createNode = ServerNode.create;
    ServerNode.create = function (options) {
        return createNode.call(this, { ...options, environment });
    };
    const bridge = new RoborockMatterBridge({
        config: { passcode: 20202021, discriminator: 3840 },
        log: { warn() {} },
    });
    const map = singleRoomMap();
    try {
        bridge.status = { state: 5, map_status: 0 };
        await bridge.createMatterNode("test");
        await bridge.node.start();
        await bridge.publishAreas({
            maps: [{ mapId: 0, name: "Floor" }],
            areas: [{ areaId: 16, mapId: 0, segmentId: 16, name: "Kitchen" }],
        });
        await bridge.endpoint.act(agent => agent.get(RoborockServiceAreaServer).selectAreas({ newAreas: [16] }));
        bridge.cloudDevice = { duid: "test" };
        bridge.cloudClient = { request: async () => map };
        await bridge.fetchLiveMap();
        let state = bridge.endpoint.stateOf(RoborockServiceAreaServer);
        assert.equal(state.currentArea, 16);
        assert.equal(state.progress[0].status, ServiceArea.OperationalStatus.Operating);
        assert.match(bridge.getLiveMapStatus(), /Kitchen/);
        map[48] = 7;
        await bridge.fetchLiveMap();
        assert.equal(state.currentArea, null);
        assert.equal(state.progress[0].status, ServiceArea.OperationalStatus.Pending);
        map[48] = (16 << 3) | 7;
        await bridge.fetchLiveMap();
        let finishRequest;
        bridge.cloudClient.request = () => new Promise(resolve => { finishRequest = resolve; });
        const stale = bridge.fetchLiveMap();
        bridge.status.map_status = 4;
        finishRequest(map);
        await assert.rejects(stale, /active map changed/);
        assert.equal(state.currentArea, null);
        bridge.status.map_status = 0;
        await bridge.onDirectStatus("test", "test", { state: 8 });
        state = bridge.endpoint.stateOf(RoborockServiceAreaServer);
        assert.equal(state.currentArea, null);
        assert.equal(state.progress[0].status, ServiceArea.OperationalStatus.Pending);
    } finally {
        ServerNode.create = createNode;
        await bridge.node?.close();
    }
});

test("blocks a selected segment whose underlying cloud room identity changed", async () => {
    const previous = { areaId: 16, mapId: 0, segmentId: 16, roomId: "101", name: "Kitchen" };
    const replacement = { ...previous, roomId: "102", name: "Bedroom" };
    const maps = [{ mapId: 0, name: "Floor" }];
    const state = {
        selectedAreas: [16], progress: [], currentArea: null,
        ...getMatterAreasAndMaps([previous], maps),
    };
    const bridge = new RoborockMatterBridge({ log: { warn() {} } });
    bridge.publishedAreas = [previous];
    bridge.publishedMaps = maps;
    bridge.endpoint = {
        act: async action => action({
            get: () => ({ state }),
            context: { transaction: { begin: async () => {}, addResources: async () => {} } },
        }),
        stateOf: () => state,
    };
    await bridge.publishAreas({ maps, areas: [replacement] });
    assert.deepEqual(bridge.areas, []);
    assert.equal(state.supportedAreas[0].areaInfo.locationInfo.locationName, "Kitchen");
    await assert.rejects(bridge.handleRunMode(MatterRunMode.CLEANING), /no longer available/);
});
