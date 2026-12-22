import test from "node:test";
import assert from "node:assert/strict";
import { getRoborockRoomMask, parseRoborockMap, renderRoborockMap } from "../src/rrmap.js";

function mapFixture(pixel, x = 5000, y = 10000) {
    const map = Buffer.alloc(20 + 28 + 4 + 8 + 8);
    map.write("rr");
    map.writeUInt16LE(20, 2);
    map.writeUInt32LE(map.length, 4);
    map.writeUInt16LE(2, 20);
    map.writeUInt16LE(28, 22);
    map.writeUInt32LE(4, 24);
    map.writeInt32LE(200, 32);
    map.writeInt32LE(100, 36);
    map.writeInt32LE(2, 40);
    map.writeInt32LE(2, 44);
    map.set([pixel, 7, 255, 143], 48);
    map.writeUInt16LE(8, 52);
    map.writeUInt16LE(8, 54);
    map.writeUInt32LE(8, 56);
    map.writeInt32LE(x, 60);
    map.writeInt32LE(y, 64);
    return map;
}

test("resolves the robot's map position and segment and renders a marker", () => {
    const map = parseRoborockMap(mapFixture(135));
    assert.deepEqual(map.robot, { x: 0, y: 0, segmentId: 16 });
    const data = renderRoborockMap(map);
    const svg = Buffer.from(data.slice("data:image/svg+xml;base64,".length), "base64").toString();
    assert.match(svg, /<circle /);
    assert.match(svg, /viewBox="0 0 2 2"/);
});

test("mirrors the displayed map and robot marker vertically without changing room identification", () => {
    const fixture = mapFixture(135);
    fixture.writeInt32LE(4, 40);
    fixture.writeInt32LE(1, 44);
    const map = parseRoborockMap(fixture);
    const svg = Buffer.from(renderRoborockMap(map).split(",")[1], "base64").toString();
    assert.match(svg, /<g transform="translate\(0 4\) scale\(1 -1\)">.*<path .*<circle cx="0\.5" cy="0\.5".*<\/g>/);
    assert.deepEqual(map.robot, { x: 0, y: 0, segmentId: 16 });
});

test("does not invent a segment on unassigned or out-of-bounds pixels", () => {
    assert.equal(parseRoborockMap(mapFixture(7)).robot.segmentId, null);
    assert.equal(parseRoborockMap(mapFixture(255)).robot.segmentId, null);
    assert.equal(parseRoborockMap(mapFixture(135, 4900)).robot, null);
    assert.equal(parseRoborockMap(mapFixture(135, 5025)).robot.segmentId, 16);
});

test("provides a compact touch-selection mask matching displayed map orientation", () => {
    const map = parseRoborockMap(mapFixture(135));
    const mask = getRoborockRoomMask(map);
    assert.deepEqual({ width: mask.width, height: mask.height }, { width: 2, height: 2 });
    assert.deepEqual([...Buffer.from(mask.segments, "base64")], [16, 255, 255, 17]);
});

test("accepts a checksum block whose data follows the declared map length", () => {
    const body = mapFixture(135);
    const footer = Buffer.alloc(28);
    footer.writeUInt16LE(1024, 0);
    footer.writeUInt16LE(8, 2);
    footer.writeUInt32LE(20, 4);
    const map = Buffer.concat([body, footer]);
    map.writeUInt32LE(body.length + 8, 4);
    assert.equal(parseRoborockMap(map).robot.segmentId, 16);
    assert.throws(() => parseRoborockMap(map.subarray(0, -1)), /Invalid Roborock map block/);
    map.writeUInt16LE(1025, body.length);
    assert.throws(() => parseRoborockMap(map), /Invalid Roborock map block/);
});

test("rejects malformed or oversized maps", () => {
    assert.throws(() => parseRoborockMap(Buffer.from("rr")), /header/);
    const invalid = mapFixture(135);
    invalid.writeInt32LE(5_000_000, 44);
    assert.throws(() => parseRoborockMap(invalid), /dimensions/);
    const truncated = mapFixture(135).subarray(0, 60);
    assert.throws(() => parseRoborockMap(truncated), /length/);
});

test("reports the response shape without logging its contents", () => {
    assert.throws(() => parseRoborockMap(["private-data"]), error =>
        /type=array, entries=1, itemTypes=string/.test(error.message) && !error.message.includes("private-data"));
    assert.throws(() => parseRoborockMap(Buffer.from([0x1f, 0x8b, 1, 2])), /type=binary, bytes=4, format=gzip/);
    assert.throws(() => parseRoborockMap("private-data"), error =>
        /type=string, characters=12/.test(error.message) && !error.message.includes("private-data"));
    assert.throws(() => parseRoborockMap(Buffer.from("rr")), /bytes=2, format=rr/);
});
