import assert from "node:assert/strict";
import test from "node:test";

import {
  frameScenarios,
  instructionDifferences,
  totalInstructions,
} from "./check-instructions.mjs";

void test("a frame's instructions may move by half a percent", () => {
  assert.deepEqual(instructionDifferences({ a: 1005, b: 995 }, { a: 1000, b: 1000 }), []);
  assert.deepEqual(instructionDifferences({ a: 1006 }, { a: 1000 }), [
    "a: 1000 -> 1006 instructions per frame",
  ]);
  assert.equal(instructionDifferences({ a: 994 }, { a: 1000 }).length, 1);
});

void test("a scenario that appears or goes is a difference", () => {
  assert.deepEqual(instructionDifferences({ a: 10 }, { b: 10 }), [
    "a: none -> 10 instructions per frame",
    "b: 10 -> none instructions per frame",
  ]);
});

void test("the total is read from callgrind's output and the scenarios from the counts", () => {
  assert.equal(totalInstructions("events: Ir\nfl=(1)\nsummary: 4211\ntotals: 4211\n"), 4211);
  assert.throws(() => totalInstructions("events: Ir\n"), /no instruction total/u);
  const counts = { "frame stream/cell": {}, "frame stream/kitty": {}, counter: {} };
  assert.deepEqual(frameScenarios(counts), ["stream"]);
});
