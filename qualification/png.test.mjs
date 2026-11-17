import assert from "node:assert/strict";
import { test } from "node:test";
import { decodePng, encodePng } from "./png.mjs";

void test("a PNG round-trips its pixels and dimensions", () => {
  const rgba = Buffer.from([
    255, 0, 0, 255, 0, 255, 0, 128, 0, 0, 255, 0, 1, 2, 3, 4, 9, 9, 9, 9, 7, 7, 7, 7,
  ]);
  const decoded = decodePng(encodePng(3, 2, rgba));
  assert.deepEqual([decoded.width, decoded.height], [3, 2]);
  assert.deepEqual(decoded.rgba, rgba);
});

void test("the encoder writes a file other tools read: signature, IHDR, IDAT, IEND", () => {
  const file = encodePng(1, 1, Buffer.from([1, 2, 3, 4]));
  assert.deepEqual([...file.subarray(0, 8)], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  assert.equal(file.toString("latin1", 12, 16), "IHDR");
  assert.ok(
    file.includes("IDAT") && file.toString("latin1", file.length - 8, file.length - 4) === "IEND",
  );
});

void test("a size that does not match the pixels is refused", () => {
  assert.throws(() => encodePng(2, 2, Buffer.alloc(4)), /does not match/u);
});
