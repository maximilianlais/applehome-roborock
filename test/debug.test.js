import test from "node:test";
import assert from "node:assert/strict";
import { sanitizeDebugValue } from "../src/debug.js";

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
