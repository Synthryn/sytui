import assert from "node:assert/strict";
import { test } from "node:test";

import { growthPerEvent, memoryFailures, rowCost } from "./figures.mjs";

const growth = (heap) =>
  growthPerEvent(
    heap.map((bytes, index) => ({ events: (index + 1) * 100, heap: bytes })),
    "heap",
  );

void test("growth is judged over the second half, when the caches are full", () => {
  assert.equal(growth([0, 50_000, 90_000, 99_000, 100_000, 100_000, 100_000, 100_000]), 0);
  assert.equal(growth([0, 0, 0, 0, 1000, 51_000, 101_000, 151_000]), 500);
});

void test("one sample that jumps and falls back is no growth", () => {
  assert.equal(growth([0, 0, 0, 0, 0, 0, 1000, 1000, 1000, 1000, 90_000, 1000]), 0);
});

void test("one step up that then holds is no growth", () => {
  assert.equal(growth([0, 0, 0, 0, 1000, 1000, 90_000, 90_000, 90_000, 90_000]), 0);
});

void test("a row costs what the longer list keeps beyond the shorter one", () => {
  const samples = [
    { rows: 200, heap: 30_000_000, inUse: 20_000_000 },
    { rows: 1200, heap: 90_000_000, inUse: 60_000_000 },
  ];
  assert.equal(rowCost(samples), 100_000);
});

void test("a figure above its limit fails by name, one that was not measured does not", () => {
  const limits = { bytesPerRow: 100, heapPerEvent: 10 };
  const failures = memoryFailures({ bytesPerRow: 101, heapPerEvent: -5 }, limits);
  assert.deepEqual(failures, ["bytesPerRow is 101, above 100"]);
  assert.deepEqual(memoryFailures({ heapPerEvent: 10 }, limits), []);
});
