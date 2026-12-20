import test from "node:test";
import assert from "node:assert/strict";
import {
    getRoborockDeviceOptions,
    getStatusFromPayload,
    requiresRoborockTwoStep,
    RoborockTwoStepRequiredError,
} from "../src/roborock-cloud.js";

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
