export const VACUUM_MODES = Object.freeze([
    { label: "Vacuum", fan: 102, water: 200, mop: 300, tags: [0x4001] },
    { label: "Mop", fan: 105, water: 203, mop: 300, tags: [0x4002] },
    { label: "Vacuum + Mop", fan: 102, water: 203, mop: 300, tags: [0x4001, 0x4002] },
    { label: "Quiet Vacuum", fan: 101, water: 200, mop: 300, tags: [0x4001, 2] },
    { label: "Balanced Vacuum", fan: 102, water: 200, mop: 300, tags: [0x4001, 0] },
    { label: "Turbo Vacuum", fan: 103, water: 200, mop: 300, tags: [0x4001, 1] },
    { label: "Max Vacuum", fan: 104, water: 200, mop: 300, tags: [0x4001, 7] },
    { label: "Max+ Vacuum", fan: 108, water: 200, mop: 300, tags: [0x4001, 8] },
]);

const STATE = Object.freeze({
    STOPPED: 0,
    RUNNING: 1,
    PAUSED: 2,
    ERROR: 3,
    SEEKING_CHARGER: 64,
    CHARGING: 65,
    DOCKED: 66,
});

const RUN_MODE_IDLE = 0;
const RUN_MODE_CLEANING = 1;
const CLEANING_STATES = new Set([5, 11, 17, 18]);
const DOCKED_STATES = new Set([8, 100]);

export function getOperationalState(status = {}) {
    const errorCode = Number(status.error_code);
    if (Number.isFinite(errorCode) && errorCode !== 0) {
        return STATE.ERROR;
    }

    const state = Number(status.state);
    if (CLEANING_STATES.has(state)) {
        return STATE.RUNNING;
    }
    if (state === 10) {
        return STATE.PAUSED;
    }
    if (state === 6 || state === 15) {
        return STATE.SEEKING_CHARGER;
    }
    if (DOCKED_STATES.has(state)) {
        return STATE.DOCKED;
    }
    return STATE.STOPPED;
}

export function getRunMode(status = {}) {
    return CLEANING_STATES.has(Number(status.state)) || Number(status.state) === 10
        ? RUN_MODE_CLEANING
        : RUN_MODE_IDLE;
}

export function getCleanModeIndex(status = {}) {
    const fan = Number(status.fan_power);
    const water = Number(status.water_box_mode);
    if (fan === 105) {
        return 1;
    }
    if (water !== 200 && Number.isFinite(water)) {
        return 2;
    }
    return new Map([[101, 3], [102, 4], [103, 5], [104, 6], [108, 7]]).get(fan) ?? 0;
}

export function getBatteryAttributes(status = {}) {
    const battery = Number(status.battery);
    const percent = Number.isFinite(battery) ? Math.min(100, Math.max(0, battery)) : 0;
    const robotState = Number(status.state);
    const chargeState =
        robotState === 100 || (robotState === 8 && percent === 100)
            ? 2
            : robotState === 8
              ? 1
              : 3;
    return {
        batPercentRemaining: Math.round(percent * 2),
        batChargeState: chargeState,
        batPresent: true,
        batFunctionalWhileCharging: true,
        batReplaceability: 0,
        batReplacementNeeded: false,
        batTimeToFullCharge: chargeState === 2 ? 0 : null,
    };
}

export function getModeCommand(modeIndex) {
    const mode = VACUUM_MODES[modeIndex];
    if (!mode) {
        return null;
    }
    return JSON.stringify({
        fan_power: mode.fan,
        water_box_mode: mode.water,
        mop_mode: mode.mop,
    });
}

export function buildAreas(floorObjects, mapObjects = {}) {
    const maps = new Map();
    const areas = [];

    for (const [objectId, object] of Object.entries(floorObjects ?? {})) {
        const match = objectId.match(/\.floors\.(\d+)\.(\d+)$/);
        if (!match || object?.type !== "state" || object.common?.type !== "boolean") {
            continue;
        }

        const mapId = Number(match[1]);
        const segmentId = Number(match[2]);
        const areaId = mapId * 1_000_000 + segmentId;
        if (!Number.isSafeInteger(areaId) || areaId < 0 || areaId > 0xffffffff) {
            continue;
        }

        if (!maps.has(mapId)) {
            const mapObject = mapObjects[`${objectId.split(".").slice(0, -1).join(".")}`];
            const rawName = mapObject?.common?.name;
            maps.set(mapId, {
                mapId,
                name: typeof rawName === "string" && rawName ? rawName : `Map ${mapId}`,
            });
        }

        const rawName = object.common?.name;
        areas.push({
            areaId,
            mapId,
            name: typeof rawName === "string" && rawName ? rawName : `Room ${segmentId}`,
            objectId,
            segmentId,
        });
    }

    return {
        maps: [...maps.values()].sort((a, b) => a.mapId - b.mapId),
        areas: areas.sort((a, b) => a.mapId - b.mapId || a.areaId - b.areaId),
    };
}

export function groupSelectedAreas(selectedAreaIds, areas) {
    const selected = new Set(selectedAreaIds ?? []);
    const matches = areas.filter(area => selected.has(area.areaId));
    if (!matches.length) {
        return null;
    }
    const mapId = matches[0].mapId;
    if (matches.some(area => area.mapId !== mapId)) {
        return { error: "Select rooms from one map at a time." };
    }
    return {
        mapId,
        areaIds: matches.map(area => area.areaId),
        segmentIds: matches.map(area => area.segmentId),
    };
}

export const MatterOperationalState = STATE;
export const MatterRunMode = Object.freeze({
    IDLE: RUN_MODE_IDLE,
    CLEANING: RUN_MODE_CLEANING,
});
