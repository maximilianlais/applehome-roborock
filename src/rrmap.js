const MAX_PIXELS = 4_000_000;

function roundEven(value) {
    const lower = Math.floor(value);
    return value - lower === 0.5 ? lower + (lower % 2 !== 0 ? 1 : 0) : Math.round(value);
}

function describeUnexpectedMap(value) {
    if (Buffer.isBuffer(value)) {
        let format = "unknown";
        if (value.length >= 2 && value[0] === 0x72 && value[1] === 0x72) format = "rr";
        else if (value.length >= 2 && value[0] === 0x1f && value[1] === 0x8b) format = "gzip";
        else if (value.length >= 4 && value[0] === 0x89 && value.toString("ascii", 1, 4) === "PNG") format = "png";
        else if (value.length && (value[0] === 0x7b || value[0] === 0x5b)) format = "json";
        return `type=binary, bytes=${value.length}, format=${format}`;
    }
    if (Array.isArray(value)) {
        const types = [...new Set(value.slice(0, 4).map(item => item === null ? "null" : Array.isArray(item) ? "array" : typeof item))];
        return `type=array, entries=${value.length}, itemTypes=${types.join("|") || "none"}`;
    }
    if (typeof value === "string") return `type=string, characters=${value.length}`;
    return `type=${value === null ? "null" : typeof value}`;
}

export function parseRoborockMap(buffer) {
    if (!Buffer.isBuffer(buffer) || buffer.length < 20 || buffer.toString("ascii", 0, 2) !== "rr") {
        throw new Error(`Invalid Roborock map header (${describeUnexpectedMap(buffer)}).`);
    }
    const end = buffer.readUInt32LE(4);
    if (end < 20 || end > buffer.length) throw new Error("Invalid Roborock map length.");
    let image;
    let position;
    for (let offset = 20; offset < end;) {
        if (offset + 8 > end) throw new Error("Incomplete Roborock map block.");
        const type = buffer.readUInt16LE(offset);
        const header = buffer.readUInt16LE(offset + 2);
        const length = buffer.readUInt32LE(offset + 4);
        const data = offset + header;
        const next = data + length;
        const trailingChecksum = type === 1024 && data === end && length === 20;
        if (header < 8 || next > buffer.length || (next > end && !trailingChecksum)) {
            throw new Error(`Invalid Roborock map block (offset=${offset}, type=${type}, header=${header}, length=${length}, declared=${end}, received=${buffer.length}).`);
        }
        if (type === 2 && header >= 28) {
            const top = buffer.readInt32LE(data - 16);
            const left = buffer.readInt32LE(data - 12);
            const height = buffer.readInt32LE(data - 8);
            const width = buffer.readInt32LE(data - 4);
            if (width <= 0 || height <= 0 || width * height > MAX_PIXELS || width * height > length) {
                throw new Error("Invalid Roborock map dimensions.");
            }
            image = { top, left, height, width, pixels: buffer.subarray(data, data + width * height) };
        } else if (type === 8 && length >= 8) {
            position = { x: buffer.readInt32LE(data), y: buffer.readInt32LE(data + 4) };
        }
        offset = next;
    }
    if (!image) throw new Error("Roborock map image is unavailable.");
    let robot = null;
    if (position) {
        const x = roundEven(position.x / 50 - image.left);
        const y = roundEven(position.y / 50 - image.top);
        if (x >= 0 && y >= 0 && x < image.width && y < image.height) {
            const pixel = image.pixels[y * image.width + x];
            robot = { x, y, segmentId: pixel !== 255 && pixel !== 7 && (pixel & 7) === 7 ? pixel >> 3 : null };
        }
    }
    return { ...image, robot };
}

export function renderRoborockMap(map) {
    const colors = ["#69a9dd", "#82c5a1", "#e8c879", "#bd9bda", "#e6a39c", "#80c9ce"];
    const paths = Array.from({ length: colors.length + 2 }, () => []);
    const step = Math.max(1, Math.ceil(Math.max(map.width, map.height) / 512));
    for (let y = 0; y < map.height; y += step) {
        let start = 0;
        let previous = -1;
        for (let x = 0; x <= map.width; x = Math.min(x + step, map.width)) {
            const pixel = x < map.width ? map.pixels[y * map.width + x] : 0;
            const color = x === map.width || pixel === 0 ? -1
                : pixel !== 255 && pixel !== 7 && (pixel & 7) === 7 ? (pixel >> 3) % colors.length
                    : (pixel & 7) === 7 ? colors.length : colors.length + 1;
            if (color !== previous) {
                if (previous >= 0) paths[previous].push(`M${start} ${y}h${x - start}v${step}H${start}z`);
                previous = color;
                start = x;
            }
            if (x === map.width) break;
        }
    }
    const palette = [...colors, "#dddddd", "#656c75"];
    const shapes = paths.map((commands, index) => commands.length
        ? `<path fill="${palette[index]}" d="${commands.join("")}"/>` : "").join("");
    const marker = map.robot
        ? `<circle cx="${map.robot.x + 0.5}" cy="${map.robot.y + 0.5}" r="2" fill="#e33" stroke="#fff" stroke-width=".5"/>`
        : "";
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${map.width} ${map.height}" shape-rendering="crispEdges"><g transform="translate(0 ${map.height}) scale(1 -1)">${shapes}${marker}</g></svg>`;
    return `data:image/svg+xml;base64,${Buffer.from(svg).toString("base64")}`;
}

export function getRoborockRoomMask(map) {
    const step = Math.max(1, Math.ceil(Math.max(map.width, map.height) / 512));
    const width = Math.ceil(map.width / step);
    const height = Math.ceil(map.height / step);
    const segments = Buffer.alloc(width * height, 255);
    for (let y = 0, row = 0; y < map.height; y += step, row++) {
        for (let x = 0, column = 0; x < map.width; x += step, column++) {
            const pixel = map.pixels[y * map.width + x];
            if (pixel !== 255 && pixel !== 7 && (pixel & 7) === 7) {
                segments[row * width + column] = pixel >> 3;
            }
        }
    }
    return { width, height, segments: segments.toString("base64") };
}
