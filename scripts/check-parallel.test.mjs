import assert from "node:assert/strict";
import test from "node:test";
import {
  defaultCpuBudget,
  formatTable,
  memoryBudgetMb,
  parseArguments,
} from "./check-parallel.mjs";

void test("the default CPU budget leaves a quarter of the cores free", () => {
  assert.equal(defaultCpuBudget(10), 7);
  assert.equal(defaultCpuBudget(3), 2);
  assert.equal(defaultCpuBudget(1), 1);
});

void test("memory budget honours a cgroup limit below physical memory and ignores 'max'", () => {
  const mib = 1024 * 1024;
  assert.equal(
    memoryBudgetMb(() => String(1024 * mib)),
    819,
  );
  const physical = memoryBudgetMb(() => "max\n");
  assert.ok(physical >= 819);
  assert.equal(
    memoryBudgetMb(() => {
      throw new Error("no cgroup");
    }),
    physical,
  );
});

void test("options parse flags, regular expressions and environment overrides", () => {
  const options = parseArguments(
    ["--jobs", "3", "--keep-going", "--only", "vitest|pack", "--skip", "native", "--table", "all"],
    {},
  );
  assert.equal(options.jobs, 3);
  assert.equal(options.keepGoing, true);
  assert.ok(options.only.test("packages/x :: vitest run"));
  assert.ok(options.skip.test("build-native.mjs"));
  assert.equal(options.table, "all");

  const fromEnvironment = parseArguments([], {
    SYTUI_CHECK_JOBS: "5",
    SYTUI_CHECK_MEMORY_MB: "2048",
  });
  assert.equal(fromEnvironment.jobs, 5);
  assert.equal(fromEnvironment.memoryMb, 2048);
  assert.equal(fromEnvironment.keepGoing, false);
});

void test("invalid options are rejected instead of ignored", () => {
  assert.throws(() => parseArguments(["--jobs", "0"], {}), /positive integer/u);
  assert.throws(() => parseArguments(["--jobs"], {}), /needs a value/u);
  assert.throws(() => parseArguments(["--frobnicate"], {}), /unknown option/u);
  assert.throws(() => parseArguments([], { SYTUI_CHECK_JOBS: "many" }), /SYTUI_CHECK_JOBS/u);
});

const result = (id, startMs, durationMs, status = "passed") => ({
  id,
  startMs,
  durationMs,
  status,
});

void test("the timing table lists slow and failed steps, hides fast passes, and totals the run", () => {
  const results = [
    result("slow-step", 1000, 20_000),
    result("quick-step", 0, 400),
    result("broken-step", 500, 1_000, "failed"),
    result("never-ran", null, 0, "cancelled"),
  ];
  const tasks = results.map((entry) => ({ id: entry.id, deps: [] }));
  const table = formatTable(results, 21_000, tasks);
  assert.match(table, /slow-step\s+1\.0s\s+20\.0s\s+passed/u);
  assert.match(table, /broken-step\s+0\.5s\s+1\.0s\s+failed/u);
  assert.match(table, /never-ran\s+-\s+0\.0s\s+cancelled/u);
  assert.doesNotMatch(table, /quick-step/u);
  assert.match(table, /wall 21\.0s \| summed step time 21\.4s \| critical path 20\.0s \| 4 steps/u);
  assert.match(formatTable(results, 21_000, tasks, "all"), /quick-step/u);
});
