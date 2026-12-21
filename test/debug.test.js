import test from "node:test";
import assert from "node:assert/strict";
import { logDebug, sanitizeDebugValue } from "../src/debug.js";

test("emits opted-in diagnostics at info level without requiring debug logging", () => {
    const messages = [];
    const adapter = { log: { info: message => messages.push(message) } };
    logDebug(adapter, { debugMode: false }, "status", { state: 5 });
    assert.deepEqual(messages, []);
    logDebug(adapter, { debugMode: true }, "status", { state: 5 });
    assert.deepEqual(messages, ['[Diagnostics] status: {"state":5}']);
});

test("redacts credentials while retaining Roborock and Matter diagnostic values", () => {
    assert.deepEqual(sanitizeDebugValue({
        state: 5,
        battery: 84,
        password: "private",
        localKey: "private",
        nested: { accessToken: "private", charge_status: 1 },
    }), {
        state: 5,
        battery: 84,
        password: "[redacted]",
        localKey: "[redacted]",
        nested: { accessToken: "[redacted]", charge_status: 1 },
    });
});
