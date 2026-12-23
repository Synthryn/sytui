import assert from "node:assert/strict";
import test from "node:test";
import { criticalPaths, runTasks } from "./check-scheduler.mjs";

const task = (id, command, extra = {}) => ({ id, command, cwd: process.cwd(), deps: [], ...extra });
const budget = { cpuBudget: 4, memoryBudgetMb: 10_000, baseEnv: process.env };
const byId = (outcome) => new Map(outcome.results.map((result) => [result.id, result]));
const end = (result) => result.startMs + result.durationMs;

/** Most tasks running at once, from the scheduler's own start and finish reports. */
async function runCounting(tasks, options, counted = tasks) {
  const ids = new Set(counted.map((probe) => probe.id));
  const running = new Set();
  let peak = 0;
  const outcome = await runTasks(tasks, {
    ...options,
    onStart: (probe) => {
      if (ids.has(probe.id)) peak = Math.max(peak, running.add(probe.id).size);
    },
    onFinish: (result) => running.delete(result.id),
  });
  return { outcome, peak };
}

void test("a task starts only after every dependency passed", async () => {
  const outcome = await runTasks(
    [task("a", "true"), task("b", "true"), task("c", "true", { deps: ["a", "b"] })],
    budget,
  );
  const results = byId(outcome);
  assert.equal(outcome.ok, true);
  assert.ok(results.get("c").startMs >= Math.max(end(results.get("a")), end(results.get("b"))));
});

void test("the CPU budget bounds concurrency while independent work still overlaps", async () => {
  const tasks = Array.from({ length: 6 }, (_, index) => task(`t${index}`, "true"));
  const { outcome, peak } = await runCounting(tasks, { ...budget, cpuBudget: 2 });
  assert.equal(outcome.ok, true);
  assert.equal(peak, 2);
});

void test("a task wider than the budget runs alone instead of deadlocking", async () => {
  const outcome = await runTasks([task("wide", "true", { cpu: 99 }), task("narrow", "true")], {
    ...budget,
    cpuBudget: 2,
  });
  assert.equal(outcome.ok, true);
});

void test("tasks sharing a lock never overlap", async () => {
  const locked = ["x", "y", "z"].map((id) => task(id, "true", { locks: ["pty"] }));
  const { outcome, peak } = await runCounting([...locked, task("free", "true")], budget, locked);
  assert.equal(outcome.ok, true);
  assert.equal(peak, 1);
});

void test("a lock with two permits admits two holders at once and no more", async () => {
  const tasks = ["x", "y", "z", "w"].map((id) => task(id, "true", { locks: ["pty"] }));
  const { outcome, peak } = await runCounting(tasks, { ...budget, lockPermits: { pty: 2 } });
  assert.equal(outcome.ok, true);
  assert.equal(peak, 2);
});

void test("memory budget bounds concurrency independently of CPU", async () => {
  const tasks = Array.from({ length: 4 }, (_, index) =>
    task(`m${index}`, "true", { memoryMb: 600 }),
  );
  const { peak } = await runCounting(tasks, { ...budget, memoryBudgetMb: 1000 });
  assert.equal(peak, 1);
});

void test("keep-going records the failure, skips dependents and runs independent work", async () => {
  const outcome = await runTasks(
    [
      task("bad", "echo boom-output; exit 3"),
      task("child", "true", { deps: ["bad"] }),
      task("other", "true"),
    ],
    { ...budget, failFast: false },
  );
  const results = byId(outcome);
  assert.equal(outcome.ok, false);
  assert.equal(results.get("bad").status, "failed");
  assert.equal(results.get("bad").code, 3);
  assert.match(results.get("bad").output, /boom-output/u);
  assert.equal(results.get("child").status, "skipped");
  assert.equal(results.get("other").status, "passed");
});

void test("fail-fast terminates running siblings instead of waiting for them", async () => {
  const outcome = await runTasks(
    [task("slow", "sleep 30"), task("bad", "exit 1"), task("later", "true", { deps: ["bad"] })],
    budget,
  );
  const results = byId(outcome);
  assert.equal(outcome.ok, false);
  assert.equal(results.get("bad").status, "failed");
  assert.equal(results.get("slow").status, "cancelled");
  assert.equal(results.get("later").status, "cancelled");
});

void test("a signalled task fails rather than passing", async () => {
  const outcome = await runTasks([task("killed", "kill -9 $$")], budget);
  assert.equal(outcome.ok, false);
  assert.equal(outcome.results[0].signal, "SIGKILL");
});

void test("per-task environment overrides the base environment", async () => {
  const outcome = await runTasks(
    [task("env", 'test "$CHECK_PROBE" = task', { env: { CHECK_PROBE: "task" } })],
    { ...budget, baseEnv: { ...process.env, CHECK_PROBE: "base" } },
  );
  assert.equal(outcome.ok, true);
});

void test("the heaviest remaining chain is started first", async () => {
  const durations = new Map([
    ["short", 1],
    ["head", 1],
    ["tail", 50],
  ]);
  const tasks = [
    task("short", "true"),
    task("head", "true"),
    task("tail", "true", { deps: ["head"] }),
  ];
  assert.ok(
    criticalPaths(tasks, durations).get("head") > criticalPaths(tasks, durations).get("short"),
  );
  const outcome = await runTasks(tasks, { ...budget, cpuBudget: 1, durations });
  const results = byId(outcome);
  assert.ok(results.get("head").startMs < results.get("short").startMs);
});

void test("a wide task is not starved by smaller tasks that would outlast its reservation", async () => {
  const durations = new Map([
    ["lead", 0.3],
    ["wide", 0.1],
    ["after-lead", 200],
    ["after-wide", 100],
    ["filler-a", 5],
    ["filler-b", 5],
  ]);
  const tasks = [
    task("lead", "true"),
    task("after-lead", "true", { deps: ["lead", "wide"] }),
    task("wide", "true", { cpu: 2 }),
    task("after-wide", "true", { deps: ["wide"] }),
    task("filler-a", "true"),
    task("filler-b", "true"),
  ];
  const outcome = await runTasks(tasks, { ...budget, cpuBudget: 2, durations });
  const results = byId(outcome);
  assert.equal(outcome.ok, true);
  assert.ok(results.get("wide").startMs < results.get("filler-a").startMs);
  assert.ok(results.get("wide").startMs < results.get("filler-b").startMs);
});

void test("a small task whose estimate ends before the reservation still backfills", async () => {
  const durations = new Map([
    // Only the estimate is long: the reservation it makes outlasts a slow spawn of the next task.
    ["lead", 500],
    ["after-lead", 200],
    ["wide", 0.1],
    ["after-wide", 100],
    ["quick", 0.1],
  ]);
  const tasks = [
    task("lead", "true"),
    task("after-lead", "true", { deps: ["lead", "wide"] }),
    task("wide", "true", { cpu: 2 }),
    task("after-wide", "true", { deps: ["wide"] }),
    task("quick", "true"),
  ];
  const outcome = await runTasks(tasks, { ...budget, cpuBudget: 2, durations });
  const results = byId(outcome);
  assert.ok(results.get("quick").startMs < results.get("wide").startMs);
});

void test("unknown dependencies and cycles are rejected before anything runs", async () => {
  await assert.rejects(
    runTasks([task("a", "true", { deps: ["nope"] })], budget),
    /unknown task nope/u,
  );
  await assert.rejects(
    runTasks([task("a", "true", { deps: ["b"] }), task("b", "true", { deps: ["a"] })], budget),
    /cycle/u,
  );
  await assert.rejects(runTasks([task("a", "true"), task("a", "true")], budget), /duplicate/u);
});
