#!/usr/bin/env node
/**
 * Counts gate: what each frame and each key press costs in frames, operations, bytes and
 * allocations. Counts hardly depend on machine load, so they are matched against counts.json on
 * every run. `--write` accepts the current values.
 */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import { join } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

import { medianFrameBench } from "./check-budgets.mjs";
import { measure } from "./pty-latency/run.mjs";

const COUNTS = fileURLToPath(new URL("counts.json", import.meta.url));
// The cell route and the scenarios without timers: the same keys draw the same frames every run.
export const SCENARIOS = [
  "counter",
  "leaf-2000",
  "leaf-2000-direct",
  "keyrepeat-text-field",
  "list-10k",
  "feed-10k",
  "feed-100k",
  "store-60hz",
  "transition",
];
// These update on timers: a loaded machine joins updates into fewer frames and commits. What they
// render and send is the same either way.
const TIMED = new Set(["store-60hz", "transition"]);
const KEYS = 10;
const FRAMES = 200;
// Terminal output is split by read timing, which moves the byte total a little between runs.
const OUTPUT_TOLERANCE = 0.02;
// Allocated bytes of one build move by about a hundredth of a percent from run to run.
const ALLOC_TOLERANCE = 0.0005;
// Whether one more frame without any work is drawn at the start depends on read timing. What the
// frames do (operations, nodes, rendered components) is the same either way and compared exactly.
const EMPTY_FRAME = { frames: 1, reactCommits: 1, encodedBytes: 32 };

/** Sums of the app's per-frame profile records. */
export function profileCounts(jsonl) {
  const counts = { frames: 0, ops: 0, nodes: 0, encodedBytes: 0, reactCommits: 0, rendered: 0 };
  for (const line of jsonl.split("\n")) {
    let record;
    try {
      record = JSON.parse(line);
    } catch {
      continue;
    }
    if (record?.event !== "sytui.profile.frame") continue;
    counts.frames += 1;
    counts.ops += record.ops;
    counts.nodes += record.nodes;
    counts.encodedBytes += record.encoded_bytes;
    counts.reactCommits += record.react_commits;
    counts.rendered += record.components_rendered;
  }
  return counts;
}

/** Every measured count that differs from the accepted one, or has none. */
export function countDifferences(measured, accepted, { sameHost }) {
  const differences = [];
  for (const name of new Set([...Object.keys(measured), ...Object.keys(accepted)])) {
    const now = measured[name] ?? {};
    const before = accepted[name] ?? {};
    for (const key of new Set([...Object.keys(now), ...Object.keys(before)])) {
      // Allocation sizes follow the allocator and the target, so they compare on one host only.
      if (!sameHost && key.includes("AllocBytes")) continue;
      const share =
        key === "outputBytes" ? OUTPUT_TOLERANCE : key.includes("AllocBytes") ? ALLOC_TOLERANCE : 0;
      const allowed = share * (before[key] ?? 0) + (EMPTY_FRAME[key] ?? 0);
      if (!(Math.abs(now[key] - before[key]) <= allowed))
        differences.push(`${name} ${key}: ${before[key] ?? "none"} -> ${now[key] ?? "none"}`);
    }
  }
  return differences;
}

async function scenarioCounts(name) {
  const dir = mkdtempSync(join(os.tmpdir(), "sytui-counts-"));
  const profile = join(dir, "profile.jsonl");
  process.env.SYTUI_BENCH_KEEP_PROFILE = profile;
  try {
    const report = await measure({
      scenarioName: name,
      route: "cell",
      keys: KEYS,
      cols: 150,
      rows: 45,
      cellPixelWidth: 9,
      cellPixelHeight: 19,
      profile: true,
      // React reports its commits and renders only in the development build.
      env: { NODE_ENV: "development" },
    });
    if (report.failures.length > 0) throw new Error(`${name}: ${report.failures.join("; ")}`);
    const counts = profileCounts(readFileSync(profile, "utf8"));
    const { rendered, ops } = counts;
    return {
      ...(TIMED.has(name) ? { rendered, ops } : { ...counts, outputBytes: report.bytes }),
      keysAnswered: report.keysAnswered,
      exitCode: report.exit.code,
    };
  } finally {
    delete process.env.SYTUI_BENCH_KEEP_PROFILE;
    rmSync(dir, { recursive: true, force: true });
  }
}

function frameCounts() {
  const rows = {};
  for (const scenario of medianFrameBench({ frames: FRAMES }, 1).scenarios) {
    const row = {
      bytesP95: scenario.bytes?.p95,
      frameAllocBytesP95: scenario.frameAllocBytes?.p95,
      layoutAllocBytesP95: scenario.layoutAllocBytes?.p95,
      graphicsDamageRectsP95: scenario.graphicsDamageRects?.p95,
    };
    // Rows a scenario does not report are absent, not null.
    rows[`frame ${scenario.name}`] = JSON.parse(
      JSON.stringify(row, (_, value) => value ?? undefined),
    );
  }
  return rows;
}

/** What a failed run prints: each difference, then the command that accepts the new values. */
export function staleReport(differences) {
  const lines = differences.map((difference) => `counts: ${difference}`);
  lines.push(
    "counts: scripts/bench/counts.json does not match this build. If the change is meant, " +
      "accept it with: pnpm run check:counts --write",
  );
  return `${lines.join("\n")}\n`;
}

async function main() {
  const { values } = parseArgs({ options: { write: { type: "boolean", default: false } } });
  const measured = frameCounts();
  for (const name of SCENARIOS) measured[name] = await scenarioCounts(name);
  const host = { platform: `${process.platform}-${process.arch}` };
  if (values.write) {
    writeFileSync(COUNTS, `${JSON.stringify({ machine: host, counts: measured }, null, 2)}\n`);
    return;
  }
  const accepted = JSON.parse(readFileSync(COUNTS, "utf8"));
  const differences = countDifferences(measured, accepted.counts, {
    sameHost: accepted.machine.platform === host.platform,
  });
  if (differences.length > 0) {
    process.stderr.write(staleReport(differences));
    process.exitCode = 1;
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await main();
