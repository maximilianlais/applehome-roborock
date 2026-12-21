import test from "node:test";
import assert from "node:assert/strict";
import {
    getRoborockDeviceOptions,
    getStatusFromPayload,
    requiresRoborockTwoStep,
    RoborockTwoStepRequiredError,
    RoborockCloudClient,
} from "../src/roborock-cloud.js";

test("correlates robot replies with the requesting device and request ID", async () => {
    const client = new RoborockCloudClient({});
    client.connected = true;
    client.userData = { rriot: { u: "user" } };
    client.mqttClient = { publish(_topic, _packet, _options, callback) { callback(); } };
    const request = client.request({ duid: "one", localKey: "test-key" }, "get_room_mapping", []);
    const id = client.messageId;
    client.handleReply("other", { dps: { 102: JSON.stringify({ id, result: [[99, 99]] }) } });
    client.handleReply("one", { dps: { 102: JSON.stringify({ id, result: [[16, 101]] }) } });
    assert.deepEqual(await request, [[16, 101]]);
    assert.equal(client.pendingRequests.size, 0);
});

test("accepts direct DPS replies with numeric or decimal-string request IDs", async () => {
    const client = new RoborockCloudClient({});
    client.connected = true;
    client.userData = { rriot: { u: "user" } };
    client.mqttClient = { publish(_topic, _packet, _options, callback) { callback(); } };
    const request = client.request({ duid: "one", localKey: "test-key" }, "get_status", []);
    const id = client.messageId;
    client.handleReply("other", { dps: { id: String(id), result: [{ state: 8 }] } });
    client.handleReply("one", { dps: { id: String(id), result: [{ state: 100, map_status: 0 }] } });
    assert.deepEqual(await request, [{ state: 100, map_status: 0 }]);
    assert.deepEqual(getStatusFromPayload({ dps: { id, result: [{ state: 100, battery: 100 }] } }),
        { state: 100, battery: 100 });
});

test("rejects robot errors and times out unanswered requests", async () => {
    const client = new RoborockCloudClient({});
    client.connected = true;
    client.userData = { rriot: { u: "user" } };
    client.mqttClient = { publish(_topic, _packet, _options, callback) { callback(); } };
    const rejected = client.request({ duid: "one", localKey: "test-key" }, "load_multi_map", [1]);
    client.handleReply("one", { dps: { 102: JSON.stringify({ id: client.messageId, error: { code: -1 } }) } });
    await assert.rejects(rejected, /returned an error \(code -1\)/);
    await assert.rejects(client.request({ duid: "one", localKey: "test-key" }, "get_status", [], 5),
        /timed out\. Received 0 MQTT message\(s\), 0 decoded for this device/);
    assert.equal(client.pendingRequests.size, 0);
});

test("cleans up pending requests when publishing fails or the connection closes", async () => {
    const client = new RoborockCloudClient({});
    client.connected = true;
    client.userData = { rriot: { u: "user" } };
    client.mqttClient = { publish() { throw new Error("offline"); } };
    await assert.rejects(client.request({ duid: "one", localKey: "test-key" }, "get_status", []), /offline/);
    assert.equal(client.pendingRequests.size, 0);
    client.mqttClient = { publish() {} };
    const pending = client.request({ duid: "one", localKey: "test-key" }, "get_status", []);
    client.rejectPendingRequests("connection closed");
    await assert.rejects(pending, /connection closed/);
    assert.equal(client.pendingRequests.size, 0);
});

test("reports MQTT delivery and decoded messages separately on timeout", async () => {
    const client = new RoborockCloudClient({});
    const device = { duid: "one", localKey: "test-key" };
    client.connected = true;
    client.devices = [device];
    client.userData = { rriot: { u: "user" } };
    client.mqttClient = { publish(_topic, _packet, _options, callback) { callback(); } };
    const unrelatedFrame = client.buildRequest(device, "get_status", []);
    const pending = client.request(device, "get_status", [], 10);
    client.handleMqttMessage(Buffer.from([0]), () => {});
    client.handleMqttMessage(unrelatedFrame, () => {});
    await assert.rejects(pending, /Received 2 MQTT message\(s\), 1 decoded for this device/);
});

test("logs Roborock requests and replies with debug-only diagnostics", async () => {
    const messages = [];
    const client = new RoborockCloudClient({ debugMode: true }, {
        log: { debug: message => messages.push(message) },
    });
    const device = { duid: "one", localKey: "private-local-key" };
    client.connected = true;
    client.userData = { rriot: { u: "user" } };
    client.mqttClient = { publish(_topic, _packet, _options, callback) { callback(); } };
    const request = client.request(device, "load_multi_map", [2]);
    client.handleReply("one", { dps: { id: client.messageId, result: ["ok"] } });
    assert.deepEqual(await request, ["ok"]);
    assert.match(messages[0], /"method":"load_multi_map"/);
    assert.match(messages[1], /"result":\["ok"\]/);
    assert.ok(messages.every(message => !message.includes("private-local-key")));
});

test("extracts V1 live status fields without confusing suction and charge status", () => {
    assert.deepEqual(getStatusFromPayload({
        dps: { 120: 0, 121: 5, 122: 88, 123: 102, 124: 200, 125: 75, 133: 1 },
    }), {
        error_code: 0, state: 5, battery: 88, fan_power: 102, water_box_mode: 200, charge_status: 1,
    });
    assert.deepEqual(getStatusFromPayload({ dps: { 123: 104 } }), { fan_power: 104 });
    assert.equal(getStatusFromPayload({ dps: { 125: 75 } }), null);
});

test("accepts status replies but ignores unrelated command replies", () => {
    assert.deepEqual(getStatusFromPayload({
        dps: { 102: JSON.stringify({ result: [{ state: 8, battery: 100 }] }), 133: 0 },
    }), { state: 8, battery: 100, charge_status: 0 });
    assert.equal(getStatusFromPayload({ dps: { 102: JSON.stringify({ result: ["ok"] }) } }), null);
    assert.equal(getStatusFromPayload({ dps: { 121: null, 122: "100" } }), null);
});

test("creates selectable options from Roborock devices without exposing device keys", () => {
    assert.deepEqual(getRoborockDeviceOptions([
        { duid: "device-1", name: "Kitchen", localKey: "private-key" },
        { duid: "device-2", name: "" },
        { duid: "device-1", name: "Duplicate" },
        { name: "Missing ID" },
    ]), [
        { value: "device-1", label: "Kitchen (device-1)" },
        { value: "device-2", label: "device-2" },
    ]);
});

test("returns no selectable options for an invalid device list", () => {
    assert.deepEqual(getRoborockDeviceOptions(null), []);
});

test("recognizes Roborock two-step verification responses", () => {
    assert.equal(requiresRoborockTwoStep({ code: 2031 }), true);
    assert.equal(requiresRoborockTwoStep({ code: "2031" }), true);
    assert.equal(requiresRoborockTwoStep({ msg: "need two-step validate" }), true);
    assert.equal(requiresRoborockTwoStep({ code: 1001, msg: "invalid password" }), false);
    assert.ok(new RoborockTwoStepRequiredError() instanceof Error);
});
