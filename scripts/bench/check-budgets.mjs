#!/usr/bin/env node
/**
 * `pnpm run check:perf`: PTY scenarios and the frame bench against the performance budgets
 * (`scripts/bench/budgets.json`) and the committed frame-bench baseline (`scripts/bench/baseline.json`).
 * Times are judged only on the machine budgets.json names and at a load of 1.0 or less; memory, CPU
 * share and encoded bytes everywhere.
 *
 *   node scripts/bench/check-budgets.mjs [--runs N] [--build] [--only SCENARIO,...] [--skip-frame-bench] [--write-baseline] [--quick] [--warm]
 *
 * Every scenario runs `runs` times and each metric is the median, so one noisy run cannot fail the
 * gate. Exit status 1 lists every exceeded budget or frame-bench regression in a table.
 */
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import os from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { compare } from "./run.mjs";

const ROOT = resolve(fileURLToPath(new URL("../..", import.meta.url)));
const BUDGETS = join(ROOT, "scripts/bench/budgets.json");
const BASELINE = join(ROOT, "scripts/bench/baseline.json");
// `pnpm run build` covers packages/* only; the showcase app has its own build.
const PACKAGE_OUTPUT = "packages/sytui/dist/index.bundle.js";
const SHOWCASE_OUTPUT = "showcase/dist/main.js";
const SOURCE_ROOTS = ["packages", "crates", "showcase/src"];

/** Newest mtime (ms) of a source file under `path`, skipping build output and dependencies. */
function newestSource(path) {
  let newest = 0;
  for (const entry of readdirSync(path, { withFileTypes: true })) {
    if (entry.name === "dist" || entry.name === "node_modules" || entry.name === "target") continue;
    const child = join(path, entry.name);
    newest = Math.max(
      newest,
      entry.isDirectory() ? newestSource(child) : entry.isFile() ? statSync(child).mtimeMs : 0,
    );
  }
  return newest;
}

/** True when `output` is missing or older than any source: a stale dist measures old code. */
function isStale(output) {
  const path = join(ROOT, output);
  if (!existsSync(path)) return true;
  const built = statSync(path).mtimeMs;
  return SOURCE_ROOTS.some((root) => newestSource(join(ROOT, root)) > built);
}

const isRecord = (value) => typeof value === "object" && value !== null && !Array.isArray(value);
const isPositive = (value) => typeof value === "number" && Number.isFinite(value) && value > 0;

/** Returns the validated budgets or throws a message naming the bad entry. */
export function parseBudgets(text) {
  const config = JSON.parse(text);
  if (!isRecord(config) || !isRecord(config.scenarios) || !Array.isArray(config.budgets))
    throw new Error("budgets: expected {scenarios, budgets}");
  if (!Number.isInteger(config.runs) || config.runs < 1)
    throw new Error("budgets: runs must be >= 1");
  for (const [name, options] of Object.entries(config.scenarios)) {
    if (!isRecord(options) || !isPositive(options.keys))
      throw new Error(`budgets: scenario ${name} needs a positive keys count`);
  }
  for (const entry of config.budgets) {
    const where = `budgets: ${entry?.label ?? JSON.stringify(entry)}`;
    if (!isRecord(entry) || typeof entry.label !== "string")
      throw new Error(`${where} needs a label`);
    if (!(entry.scenario in config.scenarios)) throw new Error(`${where} names unknown scenario`);
    if (typeof entry.metric !== "string" || entry.metric === "")
      throw new Error(`${where} needs a metric`);
    if (entry.over !== undefined && !(entry.over in config.scenarios))
      throw new Error(`${where} is measured over an unknown scenario`);
    if (!isPositive(entry.max)) throw new Error(`${where} needs a positive max`);
  }
  const frame = config.frameBench;
  if (
    !isRecord(frame) ||
    ![frame.tolerance, frame.floorUs, frame.bytesTolerance].every((v) => v >= 0)
  )
    throw new Error("budgets: frameBench needs tolerance, floorUs and bytesTolerance");
  if (typeof config.machine?.platform !== "string" || typeof config.machine.cpu !== "string")
    throw new Error("budgets: machine.platform and machine.cpu name the calibration host");
  return config;
}

export function median(values) {
  const sorted = values.toSorted((left, right) => left - right);
  const middle = sorted.length >> 1;
  return sorted.length % 2 === 1 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

/** Numeric leaves of a report keyed by dotted path (`firstByte.p50`). Null leaves are kept as null. */
export function flatten(value, prefix = "", into = new Map()) {
  if (isRecord(value)) {
    for (const [key, child] of Object.entries(value))
      flatten(child, prefix ? `${prefix}.${key}` : key, into);
  } else if (typeof value === "number" || value === null) into.set(prefix, value);
  return into;
}

/**
 * Per-metric median over runs; unmeasured runs are skipped unless they are half or more of them.
 * Memory takes the highest run: one start in several lands far above the rest.
 */
export function medianReport(reports) {
  const flat = reports.map((report) => flatten(report));
  return new Map(
    [...flat[0].keys()].map((path) => {
      const values = flat.map((report) => report.get(path));
      const measured = values.filter((v) => typeof v === "number");
      const judge = path.startsWith("rssMb.") ? (all) => Math.max(...all) : median;
      return [path, measured.length * 2 > values.length ? judge(measured) : null];
    }),
  );
}

/**
 * Memory and CPU rows hold on any machine, and so does a row `over` a scenario measured beside it. The
 * rest are timings calibrated on the baseline machine.
 */
const HOST_INDEPENDENT_UNITS = new Set(["MB", "%"]);

/** `{platform, cpu}` of this host in the form baseline.json records its machine. */
export const currentHost = () => ({
  platform: `${process.platform}-${process.arch}`,
  cpu: os.cpus()[0]?.model ?? "unknown",
});

/** The highest one-minute load at which a time says something about the code. */
const MAX_LOAD = 1;

/** Null when times can be judged under this load, else why not. */
export function loadRefusal(load) {
  return load > MAX_LOAD
    ? `timing rows are not judged: load ${load.toFixed(2)} is above ${MAX_LOAD.toFixed(1)}`
    : null;
}

/** Null when `host` is the baseline machine, else why timing rows are not gated there. */
export function hostMismatch(host, machine) {
  if (host.platform === machine?.platform && host.cpu === machine?.cpu) return null;
  return `not gated: host ${host.platform} ${host.cpu} differs from baseline ${machine?.platform} ${machine?.cpu}`;
}

/**
 * One row per budget: `{label, scenario, metric, value, max, unit, ok, gated}`; unmeasured fails.
 * A budget with `over` judges what its scenario takes beyond that one.
 * A timing row on a non-baseline host (`gateTiming` false) is measured but `gated` is false.
 */
export function evaluate(medians, budgets, gateTiming = true) {
  return budgets.map((budget) => {
    const measured = medians[budget.scenario]?.get(budget.metric) ?? null;
    const floor =
      budget.over === undefined ? 0 : (medians[budget.over]?.get(budget.metric) ?? null);
    const value = measured === null || floor === null ? null : measured - floor;
    const gated =
      gateTiming || budget.over !== undefined || HOST_INDEPENDENT_UNITS.has(budget.unit);
    return { ...budget, value, ok: value !== null && value <= budget.max, gated };
  });
}

/** The last line of a run. It never reads as a full pass while timing went unjudged. */
export function verdict(rows, failed, gateTiming) {
  if (failed > 0) return `perf: ${failed} budget failure(s)`;
  if (gateTiming) return "perf: all budgets met";
  const unjudged = rows.filter((row) => !row.gated).length;
  return `perf: judged budgets met; ${unjudged} timing row(s) were measured, not judged`;
}

/** A row fails the run when it is over budget and gated, or was not measured at all. */
export const rowFails = (row) => !row.ok && (row.gated || row.value === null);

/** The scenarios of `--quick`: the PTY scenarios only (median of the configured runs), no frame bench. */
export const QUICK_SCENARIOS = Object.freeze([
  "showcase-page",
  "showcase-idle",
  "showcase-tab",
  "leaf-2000-direct",
  "leaf-2000-direct-frame",
  "counter",
  "echo",
  "counter-cell",
  "counter-tab",
  "select-spam",
  "colorarea-drag",
  "shared-element-swap",
]);

/**
 * Frame-bench rows beyond baseline * (1 + tolerance) + floor (times; only with `gateTiming`); bytes
 * use their own tolerance. A row with no baseline fails.
 */
export function frameRegressions(rows, { tolerance, floorUs, bytesTolerance }, gateTiming = true) {
  const regressions = [];
  const check = (name, what, now, before, tol, floor) => {
    if (now === undefined || before === undefined) return;
    const limit = before * (1 + tol) + floor;
    if (now > limit) regressions.push({ name, what, now, before, limit });
  };
  for (const row of rows) {
    if (row.beforeMedianUs === undefined) {
      regressions.push({ name: row.name, what: "no baseline", now: row.medianUs });
      continue;
    }
    if (gateTiming) {
      check(row.name, "median µs", row.medianUs, row.beforeMedianUs, tolerance, floorUs);
      check(row.name, "p95 µs", row.p95Us, row.beforeP95Us, tolerance, floorUs);
    }
    check(row.name, "bytes p95", row.bytesP95, row.beforeBytesP95, bytesTolerance, 0);
  }
  return regressions;
}

const cell = (value) => (value === null ? "n/a" : String(Math.round(value * 10) / 10));

export function renderTable(rows) {
  const lines = rows.map((row) => [
    row.ok ? "ok" : rowFails(row) ? "FAIL" : "not gated",
    row.label,
    `${cell(row.value)} ${row.unit ?? ""}`.trim(),
    `<= ${row.max} ${row.unit ?? ""}`.trim(),
    row.overRuns === undefined ? "" : `runs over ${row.overRuns}`,
  ]);
  const widths = [0, 1, 2, 3, 4].map((column) =>
    Math.max(...lines.map((line) => line[column].length)),
  );
  return lines
    .map((line) =>
      line
        .map((text, column) => text.padEnd(widths[column]))
        .join("  ")
        .trimEnd(),
    )
    .join("\n");
}

export function renderRegressions(regressions) {
  return regressions
    .map((r) =>
      r.limit === undefined
        ? `FAIL  frame bench ${r.name}: no baseline row (on the baseline machine, record it with: node scripts/bench/check-budgets.mjs --write-baseline)`
        : `FAIL  frame bench ${r.name} ${r.what}: ${cell(r.now)} > ${cell(r.limit)} (baseline ${cell(r.before)})`,
    )
    .join("\n");
}

function run(command, args, options = {}) {
  const result = spawnSync(command, args, { cwd: ROOT, encoding: "utf8", ...options });
  if (result.status !== 0)
    throw new Error(
      `${command} ${args.join(" ")} failed (${result.status}):\n${result.stderr ?? ""}`,
    );
  return result.stdout;
}

async function measureScenario(name, options, runs, measure, warm, failures) {
  const reports = [];
  for (let index = 0; index < runs; index += 1) {
    process.stderr.write(`perf: ${name} ${index + 1}/${runs}\n`);
    const report = await measure({
      scenarioName: options.fixture ?? name,
      route: options.route ?? "kitty",
      keys: options.keys,
      cols: 150,
      rows: 45,
      cellPixelWidth: 9,
      cellPixelHeight: 19,
      idleSeconds: options.idle ?? 0,
      profile: options.profile === true,
      warm,
    });
    for (const failure of report.failures) failures.add(`${name}: ${failure}`);
    reports.push(report);
  }
  return reports;
}

export function medianFrameBench(config, runs) {
  const dir = mkdtempSync(join(os.tmpdir(), "sytui-perf-"));
  try {
    const reports = [];
    for (let index = 0; index < runs; index += 1) {
      process.stderr.write(`perf: frame bench ${index + 1}/${runs}\n`);
      const out = join(dir, `${index}.json`);
      run(process.execPath, [
        "scripts/bench/run.mjs",
        "--skip-wire",
        "--frames",
        String(config.frames),
        "--out",
        out,
      ]);
      reports.push(JSON.parse(readFileSync(out, "utf8")));
    }
    // Take each scenario's median across runs, keeping the first report's shape.
    const merged = structuredClone(reports[0]);
    for (const [position, scenario] of merged.scenarios.entries()) {
      for (const key of ["median", "p95"])
        scenario.totalUs[key] = median(reports.map((r) => r.scenarios[position].totalUs[key]));
      if (scenario.bytes?.p95 !== undefined)
        scenario.bytes.p95 = median(reports.map((r) => r.scenarios[position].bytes.p95));
    }
    return merged;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

async function main() {
  const { values } = parseArgs({
    options: {
      runs: { type: "string" },
      build: { type: "boolean", default: false },
      only: { type: "string" },
      "skip-frame-bench": { type: "boolean", default: false },
      "write-baseline": { type: "boolean", default: false },
      quick: { type: "boolean", default: false },
      warm: { type: "boolean", default: false },
    },
  });
  const config = parseBudgets(readFileSync(BUDGETS, "utf8"));
  const runs = values.runs === undefined ? config.runs : Number(values.runs);
  if (values.build || isStale(PACKAGE_OUTPUT)) run("pnpm", ["run", "build"], { stdio: "inherit" });
  if (values.build || isStale(SHOWCASE_OUTPUT))
    run("pnpm", ["--filter=@synthryn/sytui-showcase", "run", "build"], { stdio: "inherit" });
  if (values["write-baseline"]) {
    const baseline = medianFrameBench(config.frameBench, runs);
    writeFileSync(BASELINE, `${JSON.stringify(baseline, null, 2)}\n`);
    process.stdout.write(`wrote ${BASELINE}\n`);
    return;
  }

  const { measure } = await import("./pty-latency/run.mjs");
  const medians = {};
  const only = values.only?.split(",");
  const floors = new Set(
    config.budgets.filter(({ scenario }) => only?.includes(scenario)).map(({ over }) => over),
  );
  const selected = Object.entries(config.scenarios).filter(
    ([name]) =>
      (only === undefined || only.includes(name) || floors.has(name)) &&
      (!values.quick || QUICK_SCENARIOS.includes(name)),
  );
  // Read before measuring: the runs themselves raise the load.
  const busy = loadRefusal(os.loadavg()[0]);
  const mismatch = hostMismatch(currentHost(), config.machine);
  const gateTiming = busy === null && mismatch === null;
  process.stdout.write(`${busy ?? `load ${os.loadavg()[0].toFixed(2)}`}\n`);
  const failures = new Set();
  const overRuns = new Map();
  for (const [name, options] of selected) {
    const limits = config.budgets.filter((budget) => budget.scenario === name);
    // A memory limit is judged on at least five starts.
    const count = limits.some((budget) => budget.unit === "MB") ? Math.max(runs, 5) : runs;
    const reports = await measureScenario(name, options, count, measure, values.warm, failures);
    medians[name] = medianReport(reports);
    const flat = reports.map((report) => flatten(report));
    for (const { metric, max, over: floor } of limits) {
      const limit = max + (medians[floor]?.get(metric) ?? 0);
      const over = flat.filter((entry) => entry.get(metric) > limit).length;
      overRuns.set(`${name} ${metric}`, `${over}/${count}`);
    }
  }
  const baseline = JSON.parse(readFileSync(BASELINE, "utf8"));
  const rows = evaluate(
    medians,
    config.budgets.filter((budget) => budget.scenario in medians),
    gateTiming,
  ).map((row) => ({ ...row, overRuns: overRuns.get(`${row.scenario} ${row.metric}`) }));
  let regressions = [];
  if (!values["skip-frame-bench"] && !values.quick) {
    const frames = compare(medianFrameBench(config.frameBench, runs), baseline);
    regressions = frameRegressions(frames, config.frameBench, gateTiming);
    process.stdout.write(
      `frame bench: ${frames.length} scenarios vs baseline (${baseline.machine?.cpu})\n`,
    );
  }
  process.stdout.write(
    `machine state: ${values.warm ? "warm (cores kept awake)" : "cold (each key follows an idle gap)"}\n`,
  );
  process.stdout.write(`${renderTable(rows)}\n`);
  if (mismatch !== null) process.stdout.write(`${mismatch} (timing rows are measured only)\n`);
  if (regressions.length > 0) process.stdout.write(`${renderRegressions(regressions)}\n`);
  for (const failure of failures) process.stdout.write(`perf: ${failure}\n`);
  const failed = rows.filter(rowFails).length + regressions.length + failures.size;
  process.stdout.write(`${verdict(rows, failed, gateTiming)}\n`);
  process.exitCode = failed === 0 ? 0 : 1;
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url))
  await main();
