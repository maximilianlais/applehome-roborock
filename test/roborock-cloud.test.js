import test from "node:test";
import assert from "node:assert/strict";
import {
    getRoborockDeviceOptions,
    requiresRoborockTwoStep,
    RoborockTwoStepRequiredError,
} from "../src/roborock-cloud.js";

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
