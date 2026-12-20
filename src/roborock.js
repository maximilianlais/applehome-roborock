export const VACUUM_MODES = Object.freeze([
    { label: "Vacuum", fan: 102, water: 200, mop: 300, tags: [0x4001] },
    { label: "Mop", fan: 105, water: 203, mop: 300, tags: [0x4002] },
    { label: "Vacuum + Mop", fan: 102, water: 203, mop: 300, tags: [0x4001, 0x4002] },
    { label: "Quiet Vacuum", fan: 101, water: 200, mop: 300, tags: [0x4001, 2] },
    { label: "Balanced Vacuum", fan: 102, water: 200, mop: 300, tags: [0x4001, 0] },
    { label: "Turbo Vacuum", fan: 103, water: 200, mop: 300, tags: [0x4001, 1] },
    { label: "Max Vacuum", fan: 104, water: 200, mop: 300, tags: [0x4001, 7] },
]);

const STATE = Object.freeze({
    STOPPED: 0,
    RUNNING: 1,
    PAUSED: 2,
    ERROR: 3,
    SEEKING_CHARGER: 64,
    CHARGING: 65,
    DOCKED: 66,
    EMPTYING_DUST_BIN: 67,
    CLEANING_MOP: 68,
    UPDATING_MAPS: 70,
});

const RUN_MODE_IDLE = 0;
const RUN_MODE_CLEANING = 1;
const CLEANING_STATES = new Set([4, 5, 7, 11, 16, 17, 18]);
const RETURNING_STATES = new Set([6, 15, 26]);
const DOCK_SERVICE_STATES = new Map([
    [22, STATE.EMPTYING_DUST_BIN],
    [23, STATE.CLEANING_MOP],
    [25, STATE.CLEANING_MOP],
    [29, STATE.UPDATING_MAPS],
]);

export function getOperationalState(status = {}) {
    const errorCode = Number(status.error_code);
    if (Number.isFinite(errorCode) && errorCode !== 0) {
        return STATE.ERROR;
    }

    const state = Number(status.state);
    if (state === 9 || state === 12) {
        return STATE.ERROR;
    }
    if (CLEANING_STATES.has(state)) {
        return STATE.RUNNING;
    }
    if (state === 10) {
        return STATE.PAUSED;
    }
    if (RETURNING_STATES.has(state)) {
        return STATE.SEEKING_CHARGER;
    }
    if (state === 8) {
        const chargeState = getBatteryAttributes(status).batChargeState;
        if (chargeState === 2 || chargeState === 3) {
            return STATE.DOCKED;
        }
        return STATE.CHARGING;
    }
    if (state === 100) {
        return STATE.DOCKED;
    }
    return DOCK_SERVICE_STATES.get(state) ?? STATE.STOPPED;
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
    return new Map([[101, 3], [102, 4], [103, 5], [104, 6]]).get(fan) ?? 0;
}

export function getBatteryAttributes(status = {}) {
    const battery = status.battery == null || status.battery === "" ? NaN : Number(status.battery);
    const hasBattery = Number.isFinite(battery);
    const percent = hasBattery ? Math.min(100, Math.max(0, battery)) : null;
    const robotState = Number(status.state);
    const chargeStatus = status.charge_status == null || status.charge_status === "" ? NaN : Number(status.charge_status);
    const isAwayFromDock = CLEANING_STATES.has(robotState) || RETURNING_STATES.has(robotState) ||
        robotState === 10 || robotState === 2 || robotState === 3 || robotState === 29;
    let chargeState = 0;
    if (hasBattery && !isAwayFromDock) {
        if (
            (robotState === 100 && (!Number.isFinite(chargeStatus) || chargeStatus !== 0)) ||
            (percent === 100 && chargeStatus !== 0)
        ) {
            chargeState = 2;
        } else if (Number.isFinite(chargeStatus)) {
            chargeState = chargeStatus !== 0 ? 1 : 3;
        } else if (robotState === 8) {
            chargeState = 1;
        }
    } else if (isAwayFromDock) {
        chargeState = 3;
    }
    return {
        batPercentRemaining: percent === null ? null : Math.round(percent * 2),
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

function matterName(value, limit = 64) {
    let result = "";
    for (const character of value) {
        if (Buffer.byteLength(result + character, "utf8") > limit) {
            break;
        }
        result += character;
    }
    return result.trim();
}

function uniqueMatterName(base, used) {
    let name = matterName(base);
    for (let index = 2; used.has(name); index++) {
        const suffix = ` ${index}`;
        name = matterName(base, 64 - Buffer.byteLength(suffix, "utf8")) + suffix;
    }
    used.add(name);
    return name;
}

export function getMatterAreasAndMaps(areas, maps) {
    const collator = new Intl.Collator("de", { numeric: true, sensitivity: "base" });
    const usedMapNames = new Set();
    const usedAreaNames = new Set();
    const mapIds = new Set(areas.map(area => area.mapId));
    const supportedMaps = maps.filter(map => mapIds.has(map.mapId))
        .sort((a, b) => a.mapId - b.mapId)
        .map(map => ({
            mapId: map.mapId,
            name: uniqueMatterName(String(map.name || `Map ${map.mapId}`).trim() || `Map ${map.mapId}`, usedMapNames),
        }))
        .sort((a, b) => collator.compare(a.name, b.name) || a.mapId - b.mapId);
    const mapNames = new Map(supportedMaps.map(map => [map.mapId, map.name]));
    for (const area of areas) {
        if (!mapNames.has(area.mapId)) {
            throw new Error(`Room ${area.areaId} references unknown map ${area.mapId}.`);
        }
    }
    const supportedAreas = [...areas].sort((a, b) =>
        collator.compare(mapNames.get(a.mapId) || "", mapNames.get(b.mapId) || "") ||
        collator.compare(a.name, b.name) || a.areaId - b.areaId,
    ).map(area => {
        const roomName = String(area.name || "").trim() || `Room ${area.areaId}`;
        const mapName = mapNames.get(area.mapId);
        const name = supportedMaps.length > 1 ? `${matterName(mapName, 30)} - ${roomName}` : roomName;
        return {
            areaId: area.areaId,
            mapId: area.mapId,
            areaInfo: {
                locationInfo: {
                    locationName: uniqueMatterName(name, usedAreaNames),
                    floorNumber: null,
                    areaType: null,
                },
                landmarkInfo: null,
            },
        };
    });
    return { supportedAreas, supportedMaps };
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
