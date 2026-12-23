import test from "node:test";
import assert from "node:assert/strict";
import * as crypto from "node:crypto";
import { EventEmitter } from "node:events";
import { gzipSync } from "node:zlib";
import {
    getRoborockDeviceOptions,
    getStatusFromPayload,
    requiresRoborockTwoStep,
    RoborockTwoStepRequiredError,
    RoborockCloudClient,
} from "../src/roborock-cloud.js";

test("resubscribes before becoming ready after MQTT reconnect and rejects stale subscriptions", async () => {
    const client = new RoborockCloudClient({});
    client.userData = { rriot: { u: "user", k: "key", s: "secret", r: { m: "mqtt://example" } } };
    const mqttClient = new EventEmitter();
    const subscriptions = [];
    mqttClient.subscribe = (topic, callback) => subscriptions.push({ topic, callback });
    mqttClient.stream = { destroy() { mqttClient.emit("close"); } };
    mqttClient.end = (_force, callback) => { mqttClient.emit("close"); callback?.(); };
    client.createMqttClient = (_url, options) => {
        assert.equal(options.resubscribe, false);
        return mqttClient;
    };

    const connecting = client.connectMqtt(() => {});
    mqttClient.emit("connect");
    assert.equal(client.connected, false);
    subscriptions[0].callback(null, [{ qos: 0 }]);
    await connecting;
    assert.equal(client.connected, true);
    mqttClient.emit("close");
    mqttClient.emit("connect");
    assert.equal(client.connected, false);
    mqttClient.emit("close");
    mqttClient.emit("connect");
    subscriptions[1].callback(null, [{ qos: 0 }]);
    assert.equal(client.connected, false);
    subscriptions[2].callback(null, [{ qos: 0 }]);
    assert.equal(client.connected, true);
    assert.equal(subscriptions[0].topic, subscriptions[2].topic);
    await client.stop();
});

test("recovers from a rejected MQTT subscription after reconnect", async () => {
    const warnings = [];
    const client = new RoborockCloudClient({}, { log: { warn: message => warnings.push(message) } });
    client.userData = { rriot: { u: "user", k: "key", s: "secret", r: { m: "mqtt://example" } } };
    const mqttClient = new EventEmitter();
    const subscriptions = [];
    mqttClient.subscribe = (_topic, callback) => subscriptions.push(callback);
    let destroyed = 0;
    mqttClient.stream = { destroy() { destroyed++; mqttClient.emit("close"); } };
    mqttClient.end = (_force, callback) => { mqttClient.emit("close"); callback?.(); };
    client.createMqttClient = () => mqttClient;

    const connecting = client.connectMqtt(() => {});
    mqttClient.emit("connect");
    subscriptions[0](null, [{ qos: 0 }]);
    await connecting;
    mqttClient.emit("close");
    mqttClient.emit("connect");
    subscriptions[1](null, [{ qos: 128 }]);
    assert.equal(destroyed, 1);
    assert.equal(client.connected, false);
    assert.match(warnings[0], /subscription failed/);
    mqttClient.emit("connect");
    subscriptions[2](null, [{ qos: 0 }]);
    assert.equal(client.connected, true);
    await client.stop();
});

test("closes MQTT on initial subscription failure", async () => {
    const client = new RoborockCloudClient({});
    client.userData = { rriot: { u: "user", k: "key", s: "secret", r: { m: "mqtt://example" } } };
    const mqttClient = new EventEmitter();
    mqttClient.subscribe = (_topic, callback) => callback(null, [{ qos: 128 }]);
    let ended = false;
    mqttClient.end = () => { ended = true; mqttClient.emit("close"); };
    client.createMqttClient = () => mqttClient;
    const connecting = client.connectMqtt(() => {});
    mqttClient.emit("connect");
    await assert.rejects(connecting, /subscription was rejected/);
    assert.equal(ended, true);
    assert.equal(client.connected, false);
});

test("reconnects a stalled MQTT session and rejects outstanding requests", async () => {
    const client = new RoborockCloudClient({});
    client.userData = { rriot: { u: "user", k: "key", s: "secret", r: { m: "mqtt://example" } } };
    const mqttClient = new EventEmitter();
    mqttClient.subscribe = (_topic, callback) => callback(null, [{ qos: 0 }]);
    mqttClient.publish = () => {};
    let destroyed = 0;
    mqttClient.stream = { destroy() { destroyed++; mqttClient.emit("close"); } };
    mqttClient.end = (_force, callback) => { mqttClient.emit("close"); callback?.(); };
    client.createMqttClient = () => mqttClient;
    const connecting = client.connectMqtt(() => {});
    mqttClient.emit("connect");
    await connecting;
    const request = client.request({ duid: "one", localKey: "test-key" }, "get_status", []);
    client.reconnectMqtt();
    await assert.rejects(request, /connection closed/);
    client.reconnectMqtt();
    assert.equal(destroyed, 1);
    assert.equal(client.connected, false);
    await client.stop();
});

test("restarts reconnect when a subscription acknowledgement never arrives", async t => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const client = new RoborockCloudClient({}, { log: { warn() {} } });
    client.userData = { rriot: { u: "user", k: "key", s: "secret", r: { m: "mqtt://example" } } };
    const mqttClient = new EventEmitter();
    const subscriptions = [];
    mqttClient.subscribe = (_topic, callback) => subscriptions.push(callback);
    let destroyed = 0;
    mqttClient.stream = { destroy() { destroyed++; mqttClient.emit("close"); } };
    mqttClient.end = (_force, callback) => { mqttClient.emit("close"); callback?.(); };
    client.createMqttClient = () => mqttClient;
    const connecting = client.connectMqtt(() => {});
    mqttClient.emit("connect");
    subscriptions[0](null, [{ qos: 0 }]);
    await connecting;
    mqttClient.emit("close");
    mqttClient.emit("connect");
    t.mock.timers.tick(10000);
    assert.equal(destroyed, 1);
    subscriptions[1](null, [{ qos: 0 }]);
    assert.equal(client.connected, false);
    await client.stop();
});

function mapReplyFrame(client, device, id, map, endpoint = crypto.createHash("md5").update(client.userData.rriot.k).digest().subarray(8, 14).toString("base64")) {
    const cipher = crypto.createCipheriv("aes-128-cbc", client.mapNonce, Buffer.alloc(16));
    const contents = Buffer.concat([cipher.update(gzipSync(map)), cipher.final()]);
    const payload = Buffer.alloc(24 + contents.length);
    payload.write(endpoint);
    payload.writeUInt16LE(id, 16);
    contents.copy(payload, 24);
    const timestamp = 12345678;
    const hex = timestamp.toString(16).padStart(8, "0");
    const encoded = [5, 6, 3, 7, 1, 2, 0, 4].map(index => hex[index]).join("");
    const key = crypto.createHash("md5").update(encoded + device.localKey + "TXdfu$jyZ#TZHsg4").digest();
    const outer = crypto.createCipheriv("aes-128-ecb", key, null);
    const encrypted = Buffer.concat([outer.update(payload), outer.final()]);
    const frame = Buffer.alloc(23 + encrypted.length);
    frame.write("1.0");
    frame.writeUInt32BE(timestamp, 11);
    frame.writeUInt16BE(301, 15);
    frame.writeUInt16BE(encrypted.length, 17);
    encrypted.copy(frame, 19);
    let crc = 0xffffffff;
    for (const byte of frame.subarray(0, -4)) {
        crc ^= byte;
        for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0);
    }
    frame.writeUInt32BE((crc ^ 0xffffffff) >>> 0, frame.length - 4);
    return frame;
}

test("waits for the map frame after acknowledgement and binds it to device and request", async () => {
    const client = new RoborockCloudClient({});
    const device = { duid: "one", localKey: "test-key" };
    client.connected = true;
    client.devices = [device];
    client.userData = { rriot: { u: "user", k: "account-key" } };
    let sent;
    client.mqttClient = { publish(_topic, packet, _options, callback) { sent = packet; callback(); } };
    const pending = client.request(device, "get_map_v1", [], 1000, { map: true });
    const id = client.messageId;
    const timestamp = sent.readUInt32BE(11).toString(16).padStart(8, "0");
    const encoded = [5, 6, 3, 7, 1, 2, 0, 4].map(index => timestamp[index]).join("");
    const key = crypto.createHash("md5").update(encoded + device.localKey + "TXdfu$jyZ#TZHsg4").digest();
    const decipher = crypto.createDecipheriv("aes-128-ecb", key, null);
    const request = JSON.parse(Buffer.concat([decipher.update(sent.subarray(19, -4)), decipher.final()]).toString());
    const command = JSON.parse(request.dps[101]);
    assert.equal(command.id, id);
    assert.equal(command.security.nonce, client.mapNonce.toString("hex"));
    assert.equal(command.security.endpoint, crypto.createHash("md5").update("account-key").digest().subarray(8, 14).toString("base64"));
    client.handleReply("one", { dps: { id, result: ["ok"] } });
    assert.equal(client.pendingRequests.size, 1);
    const frame = mapReplyFrame(client, device, id, Buffer.from("map data"));
    client.handleMqttMessage(frame, () => {}, "rr/m/o/user/client/other");
    assert.equal(client.pendingRequests.size, 1);
    const wrongEndpoint = mapReplyFrame(client, device, id, Buffer.from("wrong"), "other");
    client.handleMqttMessage(wrongEndpoint, () => {}, "rr/m/o/user/client/one");
    assert.equal(client.pendingRequests.size, 1);
    client.handleMqttMessage(frame, () => {}, "rr/m/o/user/client/one/map");
    assert.equal((await pending).toString(), "map data");
    assert.equal(client.pendingRequests.size, 0);
});

test("wraps request IDs without reusing an outstanding ID", async () => {
    const client = new RoborockCloudClient({});
    const device = { duid: "one", localKey: "test-key" };
    client.connected = true;
    client.userData = { rriot: { u: "user" } };
    client.mqttClient = { publish(_topic, _packet, _options, callback) { callback(); } };
    client.messageId = 65534;
    const first = client.request(device, "get_status", []);
    assert.equal(client.messageId, 65535);
    client.messageId = 65534;
    const second = client.request(device, "get_status", []);
    assert.equal(client.messageId, 1);
    client.handleReply("one", { dps: { id: 65535, result: [] } });
    client.handleReply("one", { dps: { id: 1, result: [] } });
    await Promise.all([first, second]);
});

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
        log: { info: message => messages.push(message) },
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
