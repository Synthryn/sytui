#!/usr/bin/env node

// Runs the canonical gate (`check:serial`) as a dependency graph with bounded
// concurrency and prints a per-step timing table.
//
//   node scripts/check/check-parallel.mjs [--jobs N] [--memory-mb N] [--keep-going]
//                                   [--only REGEX] [--skip REGEX] [--list] [--table all]
//
// SYTUI_CHECK_JOBS / SYTUI_CHECK_MEMORY_MB override the detected budgets.

import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { availableParallelism, tmpdir, totalmem } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { buildCheckGraph, LOCK_PERMITS, selectTasks, skipTasks } from "./check-graph.mjs";
import { criticalPaths, runTasks } from "./check-scheduler.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const TIMINGS_PATH = join(ROOT, "dist", "check-timings.json");
const HEARTBEAT_MS = 30_000;
const SLOW_SECONDS = 5;

function positiveInteger(value, label) {
  if (!/^[1-9]\d*$/u.test(String(value))) throw new Error(`${label} must be a positive integer`);
  return Number(value);
}

/** CPU slots: three quarters of the cores, leaving headroom for wall-clock-bounded tests. */
export function defaultCpuBudget(cores = availableParallelism()) {
  return Math.max(1, Math.floor(cores * 0.75));
}

/** Memory ceiling in MB: physical memory (or cgroup limit) minus headroom. */
export function memoryBudgetMb(
  readCgroup = () => readFileSync("/sys/fs/cgroup/memory.max", "utf8"),
) {
  let bytes = totalmem();
  try {
    const limit = readCgroup().trim();
    if (/^\d+$/u.test(limit)) bytes = Math.min(bytes, Number(limit));
  } catch {
    // no cgroup v2 limit
  }
  return Math.floor((bytes * 0.8) / (1024 * 1024));
}

export function parseArguments(argv, env = process.env) {
  const options = {
    jobs:
      env.SYTUI_CHECK_JOBS === undefined
        ? defaultCpuBudget()
        : positiveInteger(env.SYTUI_CHECK_JOBS, "SYTUI_CHECK_JOBS"),
    memoryMb:
      env.SYTUI_CHECK_MEMORY_MB === undefined
        ? memoryBudgetMb()
        : positiveInteger(env.SYTUI_CHECK_MEMORY_MB, "SYTUI_CHECK_MEMORY_MB"),
    keepGoing: false,
    only: undefined,
    skip: undefined,
    list: false,
    table: "slow",
  };
  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    const value = () => {
      index += 1;
      if (argv[index] === undefined) throw new Error(`${argument} needs a value`);
      return argv[index];
    };
    if (argument === "--jobs") options.jobs = positiveInteger(value(), "--jobs");
    else if (argument === "--memory-mb") options.memoryMb = positiveInteger(value(), "--memory-mb");
    else if (argument === "--keep-going") options.keepGoing = true;
    else if (argument === "--only") options.only = new RegExp(value(), "u");
    else if (argument === "--skip") options.skip = new RegExp(value(), "u");
    else if (argument === "--list") options.list = true;
    else if (argument === "--table") options.table = value() === "all" ? "all" : "slow";
    else throw new Error(`unknown option ${argument}`);
  }
  return options;
}

function loadDurations() {
  try {
    const parsed = JSON.parse(readFileSync(TIMINGS_PATH, "utf8"));
    return new Map(Object.entries(parsed.durations ?? {}).filter(([, v]) => Number.isFinite(v)));
  } catch {
    return new Map();
  }
}

function saveDurations(previous, results) {
  const merged = new Map(previous);
  for (const result of results) {
    if (result.status === "passed")
      merged.set(result.id, Number((result.durationMs / 1000).toFixed(2)));
  }
  mkdirSync(dirname(TIMINGS_PATH), { recursive: true });
  writeFileSync(
    TIMINGS_PATH,
    `${JSON.stringify({ version: 1, durations: Object.fromEntries(merged) }, null, 1)}\n`,
  );
}

const seconds = (ms) => (ms / 1000).toFixed(1);

export function formatTable(results, wallMs, tasks, table = "slow") {
  const shown = results
    .filter(
      (result) =>
        table === "all" || result.status !== "passed" || result.durationMs >= SLOW_SECONDS * 1000,
    )
    .toSorted((left, right) => (left.startMs ?? Infinity) - (right.startMs ?? Infinity));
  const idWidth = Math.min(96, Math.max(...shown.map((result) => result.id.length), 4));
  const lines = [
    `${"step".padEnd(idWidth)}  ${"start".padStart(7)}  ${"time".padStart(7)}  status`,
  ];
  for (const result of shown) {
    const id =
      result.id.length > idWidth
        ? `${result.id.slice(0, idWidth - 1)}~`
        : result.id.padEnd(idWidth);
    const start = result.startMs === null ? "-" : `${seconds(result.startMs)}s`;
    lines.push(
      `${id}  ${start.padStart(7)}  ${`${seconds(result.durationMs)}s`.padStart(7)}  ${result.status}`,
    );
  }
  const hidden = results.length - shown.length;
  const total = results.reduce((sum, result) => sum + result.durationMs, 0);
  const durations = new Map(results.map((result) => [result.id, result.durationMs / 1000]));
  const critical = Math.max(0, ...criticalPaths(tasks, durations).values());
  if (hidden > 0)
    lines.push(`(${hidden} steps under ${SLOW_SECONDS}s omitted; --table all lists every step)`);
  lines.push(
    `wall ${seconds(wallMs)}s | summed step time ${seconds(total)}s | critical path ${critical.toFixed(1)}s | ${results.length} steps`,
  );
  return lines.join("\n");
}

export async function main(
  argv = process.argv.slice(2),
  { stdout = process.stdout, stderr = process.stderr } = {},
) {
  const options = parseArguments(argv);
  const stateDirectory = mkdtempSync(join(tmpdir(), "sytui-check-"));
  let tasks = buildCheckGraph({ root: ROOT, env: process.env, cpus: options.jobs });
  if (options.only !== undefined) {
    tasks = selectTasks(tasks, options.only);
    if (tasks.length === 0) throw new Error(`--only ${options.only.source} matched no step`);
  }
  if (options.skip !== undefined) tasks = skipTasks(tasks, options.skip);
  if (options.list) {
    for (const task of tasks) {
      const locks = task.locks.length === 0 ? "" : `, locks ${task.locks.join("+")}`;
      stdout.write(`${task.id}  [cpu ${task.cpu}, deps ${task.deps.length}${locks}]\n`);
    }
    return 0;
  }

  const durations = loadDurations();
  const baseEnv = {
    ...process.env,
    SYTUI_CHECK_STATE: join(stateDirectory, "prepared-before.json"),
  };
  const abort = new AbortController();
  for (const name of ["SIGINT", "SIGTERM"]) process.once(name, () => abort.abort());
  const running = new Map();
  let finished = 0;
  const heartbeat = setInterval(() => {
    const now = performance.now();
    const active = [...running]
      .toSorted((left, right) => left[1] - right[1])
      .slice(0, 6)
      .map(([id, at]) => `${id} (${Math.round((now - at) / 1000)}s)`);
    const more = running.size > active.length ? `; +${running.size - active.length} more` : "";
    stdout.write(
      `... ${finished}/${tasks.length} done, oldest running: ${active.join("; ")}${more}\n`,
    );
  }, HEARTBEAT_MS);
  heartbeat.unref();

  try {
    const outcome = await runTasks(tasks, {
      cpuBudget: options.jobs,
      memoryBudgetMb: options.memoryMb,
      failFast: !options.keepGoing,
      lockPermits: LOCK_PERMITS,
      baseEnv,
      durations,
      signal: abort.signal,
      onStart: (task) => running.set(task.id, performance.now()),
      onFinish: (result) => {
        running.delete(result.id);
        finished += 1;
        if (result.status === "skipped" || result.status === "cancelled") return;
        const mark = result.status === "passed" ? "ok  " : "FAIL";
        stdout.write(
          `[${String(finished).padStart(3)}/${tasks.length}] ${mark} ${result.id} ${seconds(result.durationMs)}s\n`,
        );
        if (result.status === "failed") {
          const reason =
            result.error?.message ??
            (result.signal ? `signal ${result.signal}` : `exit ${result.code}`);
          stderr.write(`----- ${result.id}: ${reason}\n${result.output}\n----- end ${result.id}\n`);
        }
      },
    });
    stdout.write(`\n${formatTable(outcome.results, outcome.wallMs, tasks, options.table)}\n`);
    saveDurations(durations, outcome.results);
    if (!outcome.ok) {
      const failed = outcome.results.filter((result) => result.status === "failed");
      stderr.write(
        `check failed: ${failed.map((result) => result.id).join(", ") || "interrupted"}\n`,
      );
    }
    return outcome.ok ? 0 : 1;
  } finally {
    clearInterval(heartbeat);
    rmSync(stateDirectory, { recursive: true, force: true });
  }
}

const invokedPath =
  process.argv[1] === undefined ? undefined : pathToFileURL(resolve(process.argv[1])).href;
if (invokedPath === import.meta.url) {
  try {
    process.exitCode = await main();
  } catch (error) {
    process.stderr.write(`check: ${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  }
}
