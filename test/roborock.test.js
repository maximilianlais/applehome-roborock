import test from "node:test";
import assert from "node:assert/strict";
import {
    buildAreas,
    getBatteryAttributes,
    getCleanModeIndex,
    getModeCommand,
    getMatterAreasAndMaps,
    getOperationalState,
    getRunMode,
    groupSelectedAreas,
    MatterOperationalState,
    MatterRunMode,
} from "../src/roborock.js";

test("maps the S7 MaxV Ultra status, battery and run state to Matter", () => {
    const status = { state: 100, error_code: 0, battery: 100, fan_power: 104, water_box_mode: 200 };
    assert.equal(getOperationalState(status), MatterOperationalState.DOCKED);
    assert.equal(getRunMode(status), MatterRunMode.IDLE);
    assert.equal(getCleanModeIndex(status), 6);
    assert.deepEqual(getBatteryAttributes(status), {
        batPercentRemaining: 200,
        batChargeLevel: 0,
        batChargeState: 2,
        batPresent: true,
        batFunctionalWhileCharging: true,
        batReplaceability: 0,
        batReplacementNeeded: false,
        batTimeToFullCharge: 0,
    });
});

test("maps cleaning, pause, return-to-dock and errors", () => {
    assert.equal(getOperationalState({ state: 1, error_code: 0 }), MatterOperationalState.STOPPED);
    assert.equal(getOperationalState({ state: 1, charge_status: 1 }), MatterOperationalState.CHARGING);
    assert.equal(getRunMode({ state: 1 }), MatterRunMode.IDLE);
    assert.equal(getOperationalState({ state: 5, error_code: 0 }), MatterOperationalState.RUNNING);
    assert.equal(getRunMode({ state: 5 }), MatterRunMode.CLEANING);
    assert.equal(getOperationalState({ state: 10, error_code: 0 }), MatterOperationalState.PAUSED);
    assert.equal(getRunMode({ state: 10 }), MatterRunMode.CLEANING);
    assert.equal(getOperationalState({ state: 6, error_code: 0 }), MatterOperationalState.SEEKING_CHARGER);
    assert.equal(getOperationalState({ state: 22, error_code: 0 }), MatterOperationalState.EMPTYING_DUST_BIN);
    assert.equal(getOperationalState({ state: 23, error_code: 0 }), MatterOperationalState.CLEANING_MOP);
    assert.equal(getOperationalState({ state: 29, error_code: 0 }), MatterOperationalState.UPDATING_MAPS);
    assert.equal(getOperationalState({ state: 5, error_code: "0" }), MatterOperationalState.RUNNING);
    assert.equal(getOperationalState({ state: 5, error_code: 7 }), MatterOperationalState.RUNNING);
});

test("maps mopping and preserves named states for unmapped activities", () => {
    for (let state = 6301; state <= 6309; state++) {
        assert.equal(getOperationalState({ state }), MatterOperationalState.RUNNING);
    }
    assert.equal(getOperationalState({ state: 6310 }), MatterOperationalState.SEEKING_CHARGER);
    for (const state of [28, 30, 32, 33, 34]) {
        assert.equal(getOperationalState({ state }, MatterOperationalState.RUNNING), MatterOperationalState.RUNNING);
        assert.equal(getOperationalState({ state, charge_status: 1 }), MatterOperationalState.CHARGING);
    }
    assert.equal(getOperationalState({ state: 2, charge_status: 1 }), MatterOperationalState.STOPPED);
    assert.equal(getOperationalState({ state: 3, charge_status: 1 }), MatterOperationalState.STOPPED);
});

test("preserves run mode during transit, dock activities and errors", () => {
    for (const state of [6, 15, 26, 6310, 22, 23, 25, 29, 9, 12]) {
        assert.equal(getRunMode({ state }, MatterRunMode.CLEANING), MatterRunMode.CLEANING);
        assert.equal(getRunMode({ state }, MatterRunMode.IDLE), MatterRunMode.IDLE);
    }
    assert.equal(getRunMode({ state: 8 }, MatterRunMode.CLEANING), MatterRunMode.IDLE);
});

test("distinguishes charging from fully docked state", () => {
    assert.equal(getOperationalState({ state: 8 }), MatterOperationalState.CHARGING);
    assert.equal(getOperationalState({ state: 100 }), MatterOperationalState.DOCKED);
    assert.equal(getBatteryAttributes({ state: 8, battery: 100 }).batChargeState, 2);
    assert.equal(getOperationalState({ state: 8, battery: 100 }), MatterOperationalState.DOCKED);
    assert.equal(getOperationalState({ state: 8, battery: 100, charge_status: null }), MatterOperationalState.DOCKED);
    assert.equal(getBatteryAttributes({ state: 8, battery: null }).batPercentRemaining, null);
    assert.equal(getBatteryAttributes({ state: 100, battery: 100 }).batChargeState, 2);
});

test("does not report charging during mapping even when a charge flag is stale", () => {
    for (const battery of [90, 100]) {
        const status = { state: 29, battery, charge_status: 1 };
        assert.equal(getBatteryAttributes(status).batChargeState, 3);
        assert.equal(getOperationalState(status), MatterOperationalState.UPDATING_MAPS);
    }
});

test("reports the robot's error state even without a separate error code", () => {
    for (const state of [9, 12]) {
        assert.equal(getOperationalState({ state, error_code: 0 }), MatterOperationalState.ERROR);
    }
});

test("treats a fully charged robot as full even when its charge flag is zero", () => {
    assert.equal(getBatteryAttributes({ state: 100, battery: 100, charge_status: 0 }).batChargeState, 2);
});

test("reports missing battery data as unknown and estimates charging time", () => {
    const unknown = getBatteryAttributes({ state: 5, battery: null });
    assert.equal(unknown.batPresent, false);
    assert.equal(unknown.batChargeState, 0);
    assert.equal(unknown.batTimeToFullCharge, null);
    const charging = getBatteryAttributes({ state: 8, battery: 80, charge_status: 1 });
    assert.equal(charging.batTimeToFullCharge, 3600);
    assert.equal(getBatteryAttributes({ state: 5, battery: 10 }).batChargeLevel, 2);
    assert.equal(getBatteryAttributes({ state: 5, battery: 19 }).batChargeLevel, 1);
    assert.equal(getBatteryAttributes({ state: 5, battery: 20 }).batChargeLevel, 0);
});

test("uses a configured full-battery threshold for the docked operational state", () => {
    assert.equal(getOperationalState({ state: 8, battery: 95 }, null, 95), MatterOperationalState.DOCKED);
    assert.equal(getOperationalState({ state: 8, battery: 94 }, null, 95), MatterOperationalState.CHARGING);
});

test("supports the reference project's optional operational state fallbacks", () => {
    const options = { extendedStates: false, chargingStates: false, faultReporting: false };
    assert.equal(getOperationalState({ state: 6 }, null, 100, options), MatterOperationalState.STOPPED);
    assert.equal(getOperationalState({ state: 23 }, null, 100, options), MatterOperationalState.RUNNING);
    assert.equal(getOperationalState({ state: 8 }, null, 100, options), MatterOperationalState.STOPPED);
    assert.equal(getOperationalState({ state: 12 }, null, 100, options), MatterOperationalState.STOPPED);
});

test("uses battery level to distinguish docked and charging as the reference does", () => {
    const full = { state: 8, battery: 100, charge_status: 1 };
    const notCharging = { state: 8, battery: 75, charge_status: 0 };
    const charging = { state: 8, battery: 75, charge_status: 1 };

    assert.equal(getBatteryAttributes(full).batChargeState, 2);
    assert.equal(getOperationalState(full), MatterOperationalState.DOCKED);
    assert.equal(getBatteryAttributes(notCharging).batChargeState, 3);
    assert.equal(getOperationalState(notCharging), MatterOperationalState.CHARGING);
    assert.equal(getOperationalState(charging), MatterOperationalState.CHARGING);
    assert.equal(getOperationalState({ ...full, error_code: 7 }), MatterOperationalState.DOCKED);
    assert.equal(getOperationalState({ state: 100, battery: 75 }), MatterOperationalState.CHARGING);
});

test("exposes Roborock cleaning-mode payloads", () => {
    assert.equal(getModeCommand(3), '{"fan_power":101,"water_box_mode":200,"mop_mode":300}');
    assert.equal(getModeCommand(6), '{"fan_power":104,"water_box_mode":200,"mop_mode":300}');
    assert.equal(getModeCommand(7), null);
    assert.equal(getModeCommand(99), null);
});

test("builds Matter room and map IDs from Roborock floor states", () => {
    const { maps, areas } = buildAreas(
        {
            "roborock.0.Devices.duid.floors.0.16": { type: "state", common: { type: "boolean", name: "Flur" } },
            "roborock.0.Devices.duid.floors.1.18": { type: "state", common: { type: "boolean", name: "Wohnzimmer" } },
            "roborock.0.Devices.duid.floors.1.name": { type: "state", common: { type: "string", name: "Map name" } },
        },
        {
            "roborock.0.Devices.duid.floors.0": { common: { name: "Erdgeschoss" } },
            "roborock.0.Devices.duid.floors.1": { common: { name: "Obergeschoss" } },
        },
    );
    assert.deepEqual(maps, [
        { mapId: 0, name: "Erdgeschoss" },
        { mapId: 1, name: "Obergeschoss" },
    ]);
    assert.equal(areas[0].areaId, 16);
    assert.equal(areas[1].areaId, 1_000_018);
    assert.deepEqual(groupSelectedAreas([16, 1_000_018], areas), {
        error: "Select rooms from one map at a time.",
    });
    assert.deepEqual(groupSelectedAreas([1_000_018], areas), {
        mapId: 1,
        areaIds: [1_000_018],
        segmentIds: [18],
    });
    assert.deepEqual(groupSelectedAreas([99], areas), { error: "Selected rooms are no longer available." });
    assert.deepEqual(groupSelectedAreas([16, 99], areas), { error: "Selected rooms are no longer available." });
    assert.equal(groupSelectedAreas([], areas), null);
});

test("publishes rooms in source order with their map labels", () => {
    const areas = [
        { areaId: 16, mapId: 0, name: "Wohnzimmer" },
        { areaId: 17, mapId: 0, name: "Bad" },
        { areaId: 1_000_016, mapId: 1, name: "Bad" },
    ];
    const maps = [{ mapId: 1, name: "Obergeschoss" }, { mapId: 0, name: "Erdgeschoss" }];
    const result = getMatterAreasAndMaps(areas, maps);
    assert.deepEqual(result.supportedAreas.map(area => [area.areaId, area.areaInfo.locationInfo.locationName]), [
        [16, "Erdgeschoss - Wohnzimmer"],
        [17, "Erdgeschoss - Bad"],
        [1_000_016, "Obergeschoss - Bad"],
    ]);
    assert.deepEqual(result.supportedMaps.map(map => map.name), ["Erdgeschoss", "Obergeschoss"]);
    assert.ok(result.supportedAreas.every(area => area.areaInfo.locationInfo.floorNumber === null));
    assert.equal(areas[0].name, "Wohnzimmer");
});

test("keeps Matter map and room names unique and within byte limits", () => {
    const longName = "Ä".repeat(80);
    const result = getMatterAreasAndMaps([
        { areaId: 1, mapId: 0, name: longName },
        { areaId: 2, mapId: 0, name: longName },
        { areaId: 3, mapId: 1, name: "Bad" },
    ], [{ mapId: 0, name: "Haus" }, { mapId: 1, name: "Haus" }]);
    const roomNames = result.supportedAreas.map(area => area.areaInfo.locationInfo.locationName);
    assert.equal(new Set(roomNames).size, 3);
    assert.ok(roomNames.every(name => Buffer.byteLength(name, "utf8") <= 64));
    assert.deepEqual(result.supportedMaps.map(map => map.name), ["Haus", "Haus 2"]);
    assert.throws(() => getMatterAreasAndMaps([{ areaId: 1, mapId: 9, name: "Bad" }], []), /unknown map/);
});

test("preserves room order without adding a fake floor when there is only one map", () => {
    const result = getMatterAreasAndMaps([
        { areaId: 2, mapId: 0, name: "Küche" },
        { areaId: 1, mapId: 0, name: "Bad" },
    ], [{ mapId: 0, name: "Map" }]);
    assert.deepEqual(result.supportedAreas.map(area => area.areaInfo.locationInfo.locationName), ["Küche", "Bad"]);
});

test("keeps source order within each map and orders maps by their first room", () => {
    const { areas, maps } = buildAreas({
        "roborock.0.Devices.duid.floors.1.18": { type: "state", common: { type: "boolean", name: "Zimmer" } },
        "roborock.0.Devices.duid.floors.0.20": { type: "state", common: { type: "boolean", name: "Wohnzimmer" } },
        "roborock.0.Devices.duid.floors.0.16": { type: "state", common: { type: "boolean", name: "Bad" } },
    });
    assert.deepEqual(areas.map(area => area.segmentId), [20, 16, 18]);
    const result = getMatterAreasAndMaps(areas, maps);
    assert.deepEqual(result.supportedMaps.map(map => map.mapId), [0, 1]);
    assert.deepEqual(getMatterAreasAndMaps([...areas].reverse(), maps).supportedMaps.map(map => map.mapId), [1, 0]);
});
