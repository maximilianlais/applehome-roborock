import test from "node:test";
import assert from "node:assert/strict";
import { RoborockMatterBridge } from "../src/bridge.js";
import { OperationalState } from "@matter/main/clusters";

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
