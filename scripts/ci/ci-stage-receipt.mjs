#!/usr/bin/env node

import { spawnSync } from "node:child_process";
import { closeSync, fsyncSync, mkdirSync, openSync, readSync, writeFileSync } from "node:fs";
import { constants } from "node:os";
import { join, resolve } from "node:path";
import { performance } from "node:perf_hooks";
import { fileURLToPath } from "node:url";
import { runRustChecks } from "../check/check-rust.mjs";

const ROOT = resolve(import.meta.dirname, "../..");
const STAGES = new Set([
  "main",
  "pty",
  "rust-fmt",
  "rust-clippy",
  "rust-test",
  "rust-metadata",
  "runtime-host",
  "runtime-slice",
  "runtime-showcase",
  "runtime-pty",
  "runtime-authority",
]);
const SIGNALS = new Set(Object.keys(constants.signals));
const EVENTS = new Set(["low", "high", "max", "oom", "oom_kill", "oom_group_kill"]);
const UNAVAILABLE = "unavailable";

function readCounterFile(path) {
  let descriptor;
  try {
    descriptor = openSync(path, "r");
    const buffer = Buffer.alloc(4097);
    const count = readSync(descriptor, buffer, 0, buffer.length, null);
    return count > 4096 ? null : buffer.toString("utf8", 0, count);
  } catch {
    return null;
  } finally {
    if (descriptor !== undefined) closeSync(descriptor);
  }
}

function numericCounter(text) {
  if (typeof text !== "string" || !/^\d{1,16}\s*$/u.test(text)) return UNAVAILABLE;
  const value = Number(text.trim());
  return Number.isSafeInteger(value) ? value : UNAVAILABLE;
}

export function stageMemoryCounters(read = readCounterFile) {
  const eventText = read("/sys/fs/cgroup/memory.events");
  let events = UNAVAILABLE;
  if (typeof eventText === "string" && eventText.length <= 4096) {
    const parsed = {};
    let valid = true;
    for (const line of eventText.trim().split("\n")) {
      const [key, value, extra] = line.trim().split(/\s+/u);
      if (!EVENTS.has(key)) continue;
      const count = numericCounter(value);
      if (extra !== undefined || count === UNAVAILABLE || Object.hasOwn(parsed, key)) {
        valid = false;
        break;
      }
      parsed[key] = count;
    }
    if (valid && Object.keys(parsed).length > 0) events = parsed;
  }
  return {
    currentBytes: numericCounter(read("/sys/fs/cgroup/memory.current")),
    peakBytes: numericCounter(read("/sys/fs/cgroup/memory.peak")),
    events,
  };
}

export function recordStage(
  stage,
  command,
  args,
  options,
  {
    directory = join(ROOT, "dist/ci-stage-receipts"),
    spawn = spawnSync,
    counters = stageMemoryCounters,
    clock = () => performance.now(),
    append = false,
  } = {},
) {
  if (!STAGES.has(stage)) throw new Error("Unknown CI receipt stage");
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const descriptor = openSync(join(directory, `${stage}.jsonl`), append ? "a" : "wx", 0o600);
  const started = clock();
  const record = (event, fields = {}) => {
    writeFileSync(
      descriptor,
      `${JSON.stringify({ stage, event, elapsedMilliseconds: Math.floor(clock() - started), memory: counters(), ...fields })}\n`,
    );
    fsyncSync(descriptor);
  };
  try {
    record("start");
    let result;
    try {
      result = spawn(command, args, options);
    } catch (error) {
      record("end", { outcome: "failed", status: null, signal: null, error: "spawn-error" });
      throw error;
    }
    const signal = SIGNALS.has(result.signal) ? result.signal : null;
    record("end", {
      outcome:
        result.status === 0 && result.error === undefined && result.signal === null
          ? "passed"
          : "failed",
      status: Number.isInteger(result.status) ? result.status : null,
      signal,
      error: result.error === undefined ? null : "spawn-error",
    });
    return result;
  } finally {
    closeSync(descriptor);
  }
}

export function runRecordedRust({
  root = ROOT,
  environment = process.env,
  scope = "all",
  ...dependencies
} = {}) {
  // The bounded test gate runs cargo once per test binary: the first run of a
  // stage must create its file (stale receipts are refused), later runs append.
  const started = new Set();
  return runRustChecks({
    root,
    environment,
    scope,
    spawn: (command, args, options) => {
      const stage = `rust-${args[0]}`;
      const append = started.has(stage);
      started.add(stage);
      return recordStage(stage, command, args, options, { ...dependencies, append });
    },
  });
}

export function runStageReceipt(args, dependencies = {}) {
  // `rust --tests` skips fmt and clippy, which the light tier already proves on every branch.
  if (args[0] === "rust" && args.length === 1) return runRecordedRust(dependencies);
  if (args[0] === "rust" && args.length === 2 && args[1] === "--tests") {
    return runRecordedRust({ ...dependencies, scope: "tests" });
  }
  const [stage, separator, command, ...commandArgs] = args;
  if (separator !== "--" || typeof command !== "string" || command.length === 0) {
    throw new Error("Expected CI stage followed by -- and a command");
  }
  const result = recordStage(
    stage,
    command,
    commandArgs,
    { stdio: "inherit", shell: false },
    dependencies,
  );
  if (result.error !== undefined) throw result.error;
  return result.status ?? 1;
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    process.exitCode = runStageReceipt(process.argv.slice(2));
  } catch {
    process.stderr.write("CI stage receipt or command failed\n");
    process.exitCode = 1;
  }
}
