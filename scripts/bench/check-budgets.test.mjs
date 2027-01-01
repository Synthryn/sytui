import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import {
  evaluate,
  flatten,
  frameRegressions,
  median,
  medianReport,
  parseBudgets,
  QUICK_SCENARIOS,
  renderTable,
  hostMismatch,
  rowFails,
  loadRefusal,
  verdict,
} from "./check-budgets.mjs";

const valid = {
  runs: 3,
  machine: { platform: "darwin-arm64", cpu: "Apple M1 Pro" },
  scenarios: { a: { keys: 5 } },
  budgets: [{ scenario: "a", metric: "firstByte.p50", max: 33, unit: "ms", label: "keypress" }],
  frameBench: { tolerance: 0.25, floorUs: 50, bytesTolerance: 0.05 },
};

void test("the committed budgets file parses", () => {
  const config = parseBudgets(readFileSync(new URL("./budgets.json", import.meta.url), "utf8"));
  assert.ok(config.budgets.length > 0);
});

void test("parseBudgets rejects malformed entries", () => {
  assert.throws(() => parseBudgets(JSON.stringify({ ...valid, runs: 0 })), /runs/);
  const unknown = { ...valid, budgets: [{ ...valid.budgets[0], scenario: "b" }] };
  assert.throws(() => parseBudgets(JSON.stringify(unknown)), /unknown scenario/);
  const noMax = { ...valid, budgets: [{ ...valid.budgets[0], max: -1 }] };
  assert.throws(() => parseBudgets(JSON.stringify(noMax)), /positive max/);
  assert.throws(() => parseBudgets(JSON.stringify({ ...valid, frameBench: {} })), /frameBench/);
  assert.equal(parseBudgets(JSON.stringify(valid)).runs, 3);
});

void test("median and medianReport ignore one noisy or unmeasured run and null a mostly unmeasured metric", () => {
  assert.equal(median([9, 1, 5]), 5);
  assert.equal(median([1, 2, 3, 10]), 2.5);
  const reports = [
    { firstByte: { p50: 20 }, idleCpuPercent: 0.5, label: "x" },
    { firstByte: { p50: 90 }, idleCpuPercent: null },
    { firstByte: { p50: 30 }, idleCpuPercent: 0.7 },
  ];
  assert.deepEqual(
    [...flatten(reports[0])],
    [
      ["firstByte.p50", 20],
      ["idleCpuPercent", 0.5],
    ],
  );
  const merged = medianReport(reports);
  assert.equal(merged.get("firstByte.p50"), 30);
  assert.ok(Math.abs(merged.get("idleCpuPercent") - 0.6) < 1e-9);
  const mostlyMissing = medianReport([{ v: null }, { v: null }, { v: 1 }]);
  assert.equal(mostlyMissing.get("v"), null);
});

void test("evaluate passes at the limit, fails above it and fails unmeasured metrics", () => {
  const medians = {
    a: new Map([
      ["firstByte.p50", 33],
      ["firstByte.p95", 50.1],
    ]),
  };
  const budgets = [
    { scenario: "a", metric: "firstByte.p50", max: 33, label: "p50" },
    { scenario: "a", metric: "firstByte.p95", max: 50, label: "p95" },
    { scenario: "a", metric: "missing", max: 1, label: "missing" },
  ];
  assert.deepEqual(
    evaluate(medians, budgets).map((row) => row.ok),
    [true, false, false],
  );
  assert.match(renderTable(evaluate(medians, budgets)), /FAIL +p95 +50.1 +<= 50/);
});

const taken = (ms) => new Map([["keyToScreen.p50", ms]]);

void test("a budget over another scenario judges the difference and fails without that scenario", () => {
  const budgets = [
    { scenario: "app", metric: "keyToScreen.p50", over: "echo", max: 16, label: "x" },
  ];
  const judge = (medians) => evaluate(medians, budgets)[0];
  assert.equal(judge({ app: taken(20), echo: taken(4) }).ok, true);
  assert.equal(judge({ app: taken(21), echo: taken(4) }).ok, false);
  assert.equal(judge({ app: taken(5) }).value, null);
  const elsewhere = evaluate({ app: taken(21), echo: taken(4) }, budgets, false)[0];
  assert.equal(
    rowFails(elsewhere),
    true,
    "the echo ran on the same machine, so it is judged there",
  );
});

const row = (medianUs, bytesP95) => ({
  name: "s",
  medianUs,
  beforeMedianUs: 100,
  p95Us: 100,
  beforeP95Us: 100,
  bytesP95,
  beforeBytesP95: 1000,
});

void test("frameRegressions allows tolerance plus floor and flags bytes growth", () => {
  const options = { tolerance: 0.25, floorUs: 50, bytesTolerance: 0.05 };
  assert.deepEqual(frameRegressions([row(175, 1050)], options), []);
  const bad = frameRegressions([row(176, 1051)], options);
  assert.deepEqual(
    bad.map((entry) => entry.what),
    ["median µs", "bytes p95"],
  );
});

void test("frame rows without a baseline fail; a foreign host skips times but still checks bytes", () => {
  const options = { tolerance: 0.25, floorUs: 50, bytesTolerance: 0.05 };
  assert.deepEqual(
    frameRegressions([{ name: "new", medianUs: 1 }], options).map((entry) => entry.what),
    ["no baseline"],
  );
  assert.deepEqual(
    frameRegressions([row(9999, 2000)], options, false).map((entry) => entry.what),
    ["bytes p95"],
  );
});

void test("times are refused above a load of 1.0", () => {
  assert.equal(loadRefusal(1), null);
  assert.match(loadRefusal(1.2), /load 1.20 is above 1.0/);
});

void test("memory takes the highest run, other metrics the median", () => {
  const merged = medianReport([
    { rssMb: { max: 90 }, ms: 1 },
    { rssMb: { max: 170 }, ms: 9 },
    { rssMb: { max: 100 }, ms: 2 },
  ]);
  assert.equal(merged.get("rssMb.max"), 170);
  assert.equal(merged.get("ms"), 2);
});

void test("the quick tier names scenarios the budgets file defines", () => {
  const config = parseBudgets(readFileSync(new URL("./budgets.json", import.meta.url), "utf8"));
  for (const name of QUICK_SCENARIOS) assert.ok(name in config.scenarios, name);
});

void test("timing rows are not gated off the baseline machine; memory and CPU rows still are", () => {
  const machine = { platform: "darwin-arm64", cpu: "Apple M1 Pro" };
  assert.equal(hostMismatch({ ...machine }, machine), null);
  const why = hostMismatch({ platform: "linux-x64", cpu: "Xeon" }, machine);
  assert.match(
    why,
    /not gated: host linux-x64 Xeon differs from baseline darwin-arm64 Apple M1 Pro/,
  );
  assert.ok(hostMismatch({ ...machine, cpu: "Apple M2" }, machine));

  const medians = {
    a: new Map([
      ["lat", 99],
      ["rss", 10],
      ["cpu", 1],
      ["gone", null],
    ]),
  };
  const budgets = [
    { scenario: "a", metric: "lat", max: 50, unit: "ms", label: "latency" },
    { scenario: "a", metric: "rss", max: 5, unit: "MB", label: "rss" },
    { scenario: "a", metric: "cpu", max: 5, unit: "%", label: "cpu" },
    { scenario: "a", metric: "gone", max: 5, unit: "ms", label: "unmeasured" },
  ];
  assert.deepEqual(
    evaluate(medians, budgets)
      .filter(rowFails)
      .map((r) => r.label),
    ["latency", "rss", "unmeasured"],
  );
  const off = evaluate(medians, budgets, false);
  assert.deepEqual(
    off.filter(rowFails).map((r) => r.label),
    ["rss", "unmeasured"],
  );
  assert.match(renderTable(off), /not gated +latency +99 ms/);
  const timingOnly = evaluate(medians, budgets.slice(0, 1), false);
  assert.equal(timingOnly.filter(rowFails).length, 0);
});

void test("a run that did not judge timing never reports that all budgets are met", () => {
  const rows = [{ gated: false }, { gated: true }];
  assert.equal(
    verdict(rows, 0, false),
    "perf: judged budgets met; 1 timing row(s) were measured, not judged",
  );
  assert.equal(verdict(rows, 0, true), "perf: all budgets met");
});
