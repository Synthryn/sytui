#!/usr/bin/env node
// Repeatable frame-time and byte benchmark: engine frames on the cell and Kitty
// routes plus the real Kitty wire replay through the native session.
//
//   node scripts/bench/run.mjs [--frames N] [--only NAME] [--out FILE] [--compare BASELINE.json] [--skip-wire]
//
// Requires CARGO_TARGET_DIR to be set by the caller when a shared target is wanted.
import { spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import os from "node:os";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(fileURLToPath(new URL("../..", import.meta.url)));

export function parseArgs(argv) {
  const options = { frames: 200, only: undefined, out: undefined, compare: undefined, wire: true };
  for (let index = 0; index < argv.length; index += 1) {
    const flag = argv[index];
    if (flag === "--skip-wire") options.wire = false;
    else if (["--frames", "--only", "--out", "--compare"].includes(flag)) {
      const value = argv[(index += 1)];
      if (value === undefined) throw new Error(`${flag} needs a value`);
      options[flag.slice(2)] = flag === "--frames" ? Number(value) : value;
    } else throw new Error(`unknown argument ${flag}`);
  }
  if (!Number.isInteger(options.frames) || options.frames < 20)
    throw new Error("--frames must be an integer of at least 20");
  return options;
}

function cargo(args, env = {}) {
  const result = spawnSync("cargo", args, {
    cwd: ROOT,
    encoding: "utf8",
    env: { ...process.env, CARGO_INCREMENTAL: "0", ...env },
    maxBuffer: 64 * 1024 * 1024,
  });
  if (result.status !== 0) throw new Error(`cargo ${args.join(" ")} failed:\n${result.stderr}`);
  return result;
}

function runEngine(options) {
  const json = resolve(os.tmpdir(), `sytui-bench-engine-${process.pid}.json`);
  const args = [
    "bench",
    "-p",
    "sytui-engine",
    "--features",
    "perf-spans",
    "--bench",
    "frame_bench",
    "--jobs",
    "4",
    "--",
    "--frames",
    String(options.frames),
    "--json",
    json,
  ];
  if (options.only) args.push("--only", options.only);
  cargo(args);
  return JSON.parse(readFileSync(json, "utf8"));
}

export function parseWireLines(stderr) {
  return stderr
    .split("\n")
    .filter((line) => line.startsWith('{"name"'))
    .map((line) => JSON.parse(line));
}

function runWire() {
  const result = cargo([
    "test",
    "--release",
    "-p",
    "sytui-native-session",
    "--lib",
    "--jobs",
    "4",
    "kitty_bench",
    "--",
    "--ignored",
    "--nocapture",
  ]);
  return parseWireLines(result.stderr);
}

export function compare(current, baseline) {
  const previous = new Map(baseline.scenarios.map((entry) => [entry.name, entry]));
  return current.scenarios.map((entry) => {
    const before = previous.get(entry.name);
    return {
      name: entry.name,
      medianUs: entry.totalUs.median,
      beforeMedianUs: before?.totalUs.median,
      p95Us: entry.totalUs.p95,
      beforeP95Us: before?.totalUs.p95,
      bytesP95: entry.bytes?.p95,
      beforeBytesP95: before?.bytes?.p95,
    };
  });
}

function main() {
  const options = parseArgs(process.argv.slice(2));
  const engine = runEngine(options);
  const report = {
    machine: {
      cpu: os.cpus()[0]?.model,
      cores: os.cpus().length,
      platform: `${os.platform()}-${os.arch()}`,
    },
    method:
      "median/p95 over measured frames after warm-up; one frame = apply + layout + commit; release profile",
    ...engine,
    wire: options.wire ? runWire() : [],
  };
  const text = `${JSON.stringify(report, null, 2)}\n`;
  if (options.out) writeFileSync(options.out, text);
  else process.stdout.write(text);
  if (options.compare) {
    const rows = compare(report, JSON.parse(readFileSync(options.compare, "utf8")));
    process.stderr.write(`${rows.map((row) => JSON.stringify(row)).join("\n")}\n`);
  }
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url))
  main();
