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
const CLEANING_STATES = new Set([4, 5, 7, 11, 16, 17, 18, 6301, 6302, 6303, 6304, 6305, 6306, 6307, 6308, 6309]);
const RETURNING_STATES = new Set([6, 15, 26, 6310]);
const UNNAMED_STATES = new Set([28, 30, 32, 33, 34]);
const DOCK_SERVICE_STATES = new Map([
    [22, STATE.EMPTYING_DUST_BIN],
    [23, STATE.CLEANING_MOP],
    [25, STATE.CLEANING_MOP],
    [29, STATE.UPDATING_MAPS],
]);

export function getRobotOperationalState(status = {}, previousState = null) {
    const state = status.state == null || status.state === "" ? NaN : Number(status.state);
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
        return STATE.CHARGING;
    }
    if (state === 100) {
        return STATE.DOCKED;
    }
    if (state === 2 || state === 3) {
        return STATE.STOPPED;
    }
    if (DOCK_SERVICE_STATES.has(state)) {
        return DOCK_SERVICE_STATES.get(state);
    }
    if (UNNAMED_STATES.has(state) && previousState !== null) {
        return previousState;
    }
    const chargeStatus = status.charge_status == null || status.charge_status === "" ? NaN : Number(status.charge_status);
    return Number.isFinite(chargeStatus) && chargeStatus !== 0 ? STATE.CHARGING : STATE.STOPPED;
}

export function getOperationalState(status = {}, previousState = null, chargedBatteryThreshold = 100, options = {}) {
    const state = getRobotOperationalState(status, previousState);
    if (state === STATE.ERROR && options.faultReporting === false) return STATE.STOPPED;
    if (options.extendedStates === false) {
        if (state === STATE.SEEKING_CHARGER) return STATE.STOPPED;
        if ([STATE.EMPTYING_DUST_BIN, STATE.CLEANING_MOP, STATE.UPDATING_MAPS].includes(state)) return STATE.RUNNING;
    }
    if (options.chargingStates === false && (state === STATE.CHARGING || state === STATE.DOCKED)) return STATE.STOPPED;
    const battery = status.battery == null || status.battery === "" ? NaN : Number(status.battery);
    const threshold = Number(chargedBatteryThreshold);
    const full = Number.isFinite(threshold) ? Math.min(100, Math.max(1, Math.round(threshold))) : 100;
    if ((state === STATE.CHARGING || state === STATE.DOCKED) && Number.isFinite(battery)) {
        return battery >= full ? STATE.DOCKED : STATE.CHARGING;
    }
    return state;
}

export function getRunMode(status = {}, previousMode = RUN_MODE_IDLE, previousState = null) {
    const state = getRobotOperationalState(status, previousState);
    if ([STATE.SEEKING_CHARGER, STATE.EMPTYING_DUST_BIN, STATE.CLEANING_MOP, STATE.UPDATING_MAPS, STATE.ERROR].includes(state)) {
        return previousMode;
    }
    return state === STATE.RUNNING || state === STATE.PAUSED ? RUN_MODE_CLEANING : RUN_MODE_IDLE;
}

export function remembersRobotState(status = {}) {
    return status.state != null && status.state !== "" && Number.isFinite(Number(status.state)) &&
        !UNNAMED_STATES.has(Number(status.state));
}

export function getCleanModeIndex(status = {}) {
    const fan = status.fan_power == null || status.fan_power === "" ? NaN : Number(status.fan_power);
    const rawWater = status.water_box_mode ?? status.water_box_custom_mode;
    const water = rawWater == null || rawWater === "" ? NaN : Number(rawWater);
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
    if (!hasBattery) {
        chargeState = 0;
    } else if (!isAwayFromDock) {
        if (
            robotState === 100 ||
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
        batChargeLevel: percent !== null && percent <= 10 ? 2 : percent !== null && percent < 20 ? 1 : 0,
        batChargeState: chargeState,
        batPresent: hasBattery,
        batFunctionalWhileCharging: true,
        batReplaceability: 0,
        batReplacementNeeded: false,
        batTimeToFullCharge: chargeState === 2 ? 0 : chargeState === 1 ? Math.ceil(100 - percent) * 180 : null,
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
        areas: areas.sort((a, b) => a.mapId - b.mapId),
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
    const usedMapNames = new Set();
    const usedAreaNames = new Set();
    const mapsById = new Map(maps.map(map => [map.mapId, map]));
    const supportedMaps = [];
    for (const mapId of new Set(areas.map(area => area.mapId))) {
        const map = mapsById.get(mapId);
        if (!map) {
            throw new Error(`Room references unknown map ${mapId}.`);
        }
        supportedMaps.push({
            mapId,
            name: uniqueMatterName(String(map.name || `Map ${mapId}`).trim() || `Map ${mapId}`, usedMapNames),
        });
    }
    const mapNames = new Map(supportedMaps.map(map => [map.mapId, map.name]));
    const supportedAreas = areas.map(area => {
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
    if (matches.length !== selected.size) {
        return { error: "Selected rooms are no longer available." };
    }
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
