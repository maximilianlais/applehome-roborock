import test from "node:test";
import assert from "node:assert/strict";
import { matterSoftwareVersion, RoborockMatterBridge, RoborockServiceAreaServer } from "../src/bridge.js";
import { OperationalState, ServiceArea } from "@matter/main/clusters";
import { MatterRunMode } from "../src/roborock.js";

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

test("publishes an operational error for error states without an error code", async () => {
    const bridge = new RoborockMatterBridge({ config: {} });
    const writes = [];
    bridge.endpoint = { setStateOf: async (behavior, state) => writes.push({ behavior, state }) };

    await bridge.updateMatterState({ state: 9, error_code: 0 });

    assert.equal(writes[0].state.operationalState, 3);
    assert.equal(writes[0].state.operationalError.errorStateId, OperationalState.ErrorState.UnableToCompleteOperation);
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
    await bridge.handleRunMode(MatterRunMode.CLEANING);
    assert.equal(command, undefined);
    assert.match(warnings[0], /no longer available/);
});

function directMapBridge() {
    const calls = [];
    let activeMap = 0;
    let robotState = 8;
    const bridge = new RoborockMatterBridge({ config: {}, log: { warn() {} } });
    bridge.cloudDevice = { duid: "test" };
    bridge.cloudClient = {
        homeData: { rooms: [{ id: 101, name: "Küche" }, { id: 102, name: "Bad" }] },
        async request(_device, method, params) {
            calls.push([method, params]);
            if (method === "get_status") return [{ state: robotState, map_status: activeMap << 2 }];
            if (method === "get_multi_maps_list") return [{ map_info: [
                { mapFlag: 0, name: "Erdgeschoss" }, { mapFlag: 1, name: "Obergeschoss" },
            ] }];
            if (method === "load_multi_map") { activeMap = params[0]; return ["ok"]; }
            if (method === "get_room_mapping") return activeMap === 0 ? [[16, 101]] : [[16, 102]];
            if (method === "app_segment_clean") return ["ok"];
            throw new Error(`Unexpected request: ${method}`);
        },
    };
    return { bridge, calls, setState: value => { robotState = value; }, activeMap: () => activeMap };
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
    assert.deepEqual(calls.at(-1), ["app_segment_clean", [[16]]]);
});

test("never switches maps or publishes guessed rooms while the robot is busy", async () => {
    const { bridge, calls, setState } = directMapBridge();
    setState(5);
    await assert.rejects(bridge.loadDirectAreas(), /busy/);
    await assert.rejects(bridge.startRoomCleaning({ mapId: 1, segmentIds: [16] }), /busy/);
    assert.deepEqual(bridge.areas, []);
    assert.ok(!calls.some(([method]) => method === "load_multi_map" || method === "app_segment_clean"));
});

test("restores the original map and leaves room selection empty if mapping fails", async () => {
    const { bridge, activeMap } = directMapBridge();
    const request = bridge.cloudClient.request;
    bridge.cloudClient.request = async (...args) => {
        if (args[1] === "get_room_mapping" && activeMap() === 1) throw new Error("no reply");
        return request(...args);
    };
    await assert.rejects(bridge.loadDirectAreas(), /no reply/);
    assert.equal(activeMap(), 0);
    assert.deepEqual(bridge.areas, []);
});
