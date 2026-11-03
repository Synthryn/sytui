import assert from "node:assert/strict";
import test from "node:test";
import { compare, parseArgs, parseWireLines } from "./run.mjs";

void test("parseArgs rejects unknown flags and too-short runs", () => {
  assert.throws(() => parseArgs(["--bogus"]), /unknown argument/);
  assert.throws(() => parseArgs(["--frames", "5"]), /at least 20/);
  assert.throws(() => parseArgs(["--out"]), /needs a value/);
  assert.deepEqual(parseArgs(["--frames", "50", "--skip-wire"]).wire, false);
});

void test("parseWireLines keeps only the benchmark JSON records from cargo output", () => {
  const stderr = 'noise\n{"name":"stream","route":"kitty-wire"}\nrunning 1 test\n';
  assert.deepEqual(parseWireLines(stderr), [{ name: "stream", route: "kitty-wire" }]);
});

void test("compare pairs scenarios by name and tolerates new ones", () => {
  const base = {
    scenarios: [{ name: "a/cell", totalUs: { median: 10, p95: 20 }, bytes: { p95: 5 } }],
  };
  const now = {
    scenarios: [
      { name: "a/cell", totalUs: { median: 4, p95: 8 }, bytes: { p95: 5 } },
      { name: "b/cell", totalUs: { median: 1, p95: 2 }, bytes: { p95: 0 } },
    ],
  };
  const rows = compare(now, base);
  assert.equal(rows[0].beforeMedianUs, 10);
  assert.equal(rows[0].medianUs, 4);
  assert.equal(rows[1].beforeMedianUs, undefined);
});
