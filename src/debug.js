const SENSITIVE_FIELD = /password|token|secret|local.?key|credential|email|nonce|authorization|^mac$/i;
const MAX_DEBUG_ITEMS = 50;
const MAX_DEBUG_STRING_LENGTH = 240;

export function sanitizeDebugValue(value, depth = 0, seen = new WeakSet()) {
    if (value === null || typeof value === "boolean" || typeof value === "number") {
        return value;
    }
    if (typeof value === "string") {
        return value.length > MAX_DEBUG_STRING_LENGTH
            ? `${value.slice(0, MAX_DEBUG_STRING_LENGTH)}…`
            : value;
    }
    if (typeof value !== "object") {
        return String(value);
    }
    if (seen.has(value)) {
        return "[Circular]";
    }
    if (depth >= 4) {
        return Array.isArray(value) ? `[Array(${value.length})]` : `[Object(${Object.keys(value).length} keys)]`;
    }
    seen.add(value);
    if (Array.isArray(value)) {
        const items = value.slice(0, MAX_DEBUG_ITEMS).map(item => sanitizeDebugValue(item, depth + 1, seen));
        if (value.length > MAX_DEBUG_ITEMS) {
            items.push(`[${value.length - MAX_DEBUG_ITEMS} more items]`);
        }
        return items;
    }
    const entries = Object.entries(value).slice(0, MAX_DEBUG_ITEMS).map(([key, item]) => [
        key,
        SENSITIVE_FIELD.test(key) ? "[redacted]" : sanitizeDebugValue(item, depth + 1, seen),
    ]);
    if (Object.keys(value).length > MAX_DEBUG_ITEMS) {
        entries.push(["_truncatedFields", Object.keys(value).length - MAX_DEBUG_ITEMS]);
    }
    return Object.fromEntries(entries);
}

export function logDebug(adapter, config, label, details) {
    if (config?.debugMode !== true || typeof adapter?.log?.info !== "function") {
        return;
    }
    adapter.log.info(`[Diagnostics] ${label}: ${JSON.stringify(sanitizeDebugValue(details))}`);
}
