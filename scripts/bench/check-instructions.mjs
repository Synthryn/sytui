#!/usr/bin/env node
/**
 * Instruction gate: CPU instructions per engine frame, counted by valgrind's callgrind, against
 * instructions.json. Instruction counts barely move with machine load, so a change of more than
 * half a percent is a change in the work done. Linux only. `--write` records the current figures;
 * they hold for the architecture and toolchain that measured them.
 */
import { execFile } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import { join, resolve } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { parseArgs, promisify } from "node:util";

const ROOT = resolve(fileURLToPath(new URL("../..", import.meta.url)));
const RECORDED = fileURLToPath(new URL("instructions.json", import.meta.url));
const COUNTS = fileURLToPath(new URL("counts.json", import.meta.url));
export const TOLERANCE = 0.005;
// Two run lengths: their difference leaves start-up and warm-up frames out.
const SHORT = 20;
const LONG = 60;

/** The frame bench's scenarios, as counts.json names them (`frame <scenario>/<route>`). */
export function frameScenarios(counts) {
  const names = Object.keys(counts).flatMap((key) => /^frame (.+)\//u.exec(key)?.[1] ?? []);
  return [...new Set(names)];
}

/** The instruction total of a callgrind output file. */
export function totalInstructions(text) {
  const match = /^(?:summary|totals):\s+(\d+)/mu.exec(text);
  if (match === null) throw new Error("callgrind wrote no instruction total");
  return Number(match[1]);
}

/** Every scenario whose figure left the tolerance, or has none on one side. */
export function instructionDifferences(measured, recorded) {
  return [...new Set([...Object.keys(measured), ...Object.keys(recorded)])].flatMap((name) => {
    const now = measured[name];
    const before = recorded[name];
    if (Math.abs(now - before) <= TOLERANCE * before) return [];
    return [`${name}: ${before ?? "none"} -> ${now ?? "none"} instructions per frame`];
  });
}

/** What to report against `recorded`; empty when every figure was compared and held. */
export function instructionReport(arch, measured, recorded) {
  if (recorded?.arch !== arch) {
    return [
      `nothing was compared: no figures are recorded for ${arch}. Record them on such a machine with ` +
        "`node scripts/bench/check-instructions.mjs --write`; measured now:",
      JSON.stringify(measured, null, 2),
    ];
  }
  const differences = instructionDifferences(measured, recorded.instructions);
  if (differences.length === 0) return [];
  return [...differences, "if the change is meant, accept it with --write"];
}

const execute = promisify(execFile);

/** Runs a command to its end; its failure carries what it wrote to stderr. */
async function run(command, args) {
  const { stdout } = await execute(command, args, {
    cwd: ROOT,
    env: { ...process.env, CARGO_INCREMENTAL: "0" },
    maxBuffer: 64 * 1024 * 1024,
  });
  return stdout;
}

/** Builds the frame bench and returns its executable. */
async function benchExecutable() {
  const messages = await run("cargo", [
    "bench",
    "-p",
    "sytui-engine",
    "--features",
    "perf-spans",
    "--bench",
    "frame_bench",
    "--jobs",
    "4",
    "--no-run",
    "--message-format=json",
  ]);
  for (const line of messages.split("\n")) {
    if (line === "") continue;
    const message = JSON.parse(line);
    if (message.reason === "compiler-artifact" && message.target.name === "frame_bench")
      return message.executable;
  }
  throw new Error("cargo built no frame_bench executable");
}

async function count(executable, scenario, frames, dir) {
  const out = join(dir, `${scenario}-${frames}.out`);
  await run("valgrind", [
    "--tool=callgrind",
    `--callgrind-out-file=${out}`,
    executable,
    "--only",
    scenario,
    "--frames",
    String(frames),
  ]);
  return totalInstructions(readFileSync(out, "utf8"));
}

/** Counts side by side, one process per core: what else runs does not change a count. */
async function measure(scenarios) {
  const executable = await benchExecutable();
  const dir = mkdtempSync(join(os.tmpdir(), "sytui-instructions-"));
  const totals = new Map();
  const waiting = scenarios.flatMap((name) => [LONG, SHORT].map((frames) => ({ name, frames })));
  const work = async () => {
    for (let next = waiting.shift(); next !== undefined; next = waiting.shift()) {
      const total = await count(executable, next.name, next.frames, dir);
      totals.set(`${next.name} ${next.frames}`, total);
    }
  };
  try {
    await Promise.all(Array.from({ length: os.availableParallelism() }, work));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  return Object.fromEntries(
    scenarios.map((name) => {
      const frames = totals.get(`${name} ${LONG}`) - totals.get(`${name} ${SHORT}`);
      return [name, Math.round(frames / (LONG - SHORT))];
    }),
  );
}

async function main() {
  const { values } = parseArgs({ options: { write: { type: "boolean", default: false } } });
  const measured = await measure(frameScenarios(JSON.parse(readFileSync(COUNTS, "utf8")).counts));
  const arch = `${process.platform}-${process.arch}`;
  if (values.write) {
    writeFileSync(RECORDED, `${JSON.stringify({ arch, instructions: measured }, null, 2)}\n`);
    return;
  }
  const recorded = existsSync(RECORDED) ? JSON.parse(readFileSync(RECORDED, "utf8")) : null;
  const report = instructionReport(arch, measured, recorded);
  for (const line of report) process.stderr.write(`instructions: ${line}\n`);
  if (report.length > 0) process.exitCode = 1;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await main();
