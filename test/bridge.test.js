import test from "node:test";
import assert from "node:assert/strict";
import { RoborockMatterBridge } from "../src/bridge.js";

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
    assert.equal(bridge.getMatterConnectionStatus(), "Matter bridge is not running.");

    bridge.node = {
        state: {
            commissioning: { pairingCodes: { qrPairingCode: "MT:sample-qr" } },
            sessions: {
                sessions: {
                    active: { fabric: { fabricId: "fabric" } },
                    commissioning: {},
                },
            },
        },
    };

    assert.equal(bridge.getMatterPairingCode(), "MT:sample-qr");
    assert.equal(bridge.getMatterConnectionStatus(), "Connected Matter controller(s): 1.");
});

test("reports when no Matter controller is currently connected", () => {
    const bridge = new RoborockMatterBridge({ config: {} });
    bridge.node = { state: { sessions: { sessions: {} } } };

    assert.equal(bridge.getMatterConnectionStatus(), "No Matter controller connected.");
});
