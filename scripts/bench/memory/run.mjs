#!/usr/bin/env node
/**
 * Memory a terminal app keeps, in a real PTY on Linux with glibc: what V8 holds after a collection
 * plus what the allocator has in use. Unlike the resident size it does not count free pages, so a
 * rise is memory somebody still holds.
 *
 * usage: node scripts/bench/memory/run.mjs [--route cell|kitty] [--tours N] [--pages 7,8]
 *          [--rows-only | --soak-only | --spinner-only] [--json FILE]
 *
 * The soak tours showcase pages, ten events on each: a click, pointer moves and Tab presses. It samples
 * after every tour, on the same page, and judges the second half, when the caches are full. The row
 * cost is the difference between two lists of mounted rows. The spinner measure runs only when asked
 * for: it prints what an app that only waits takes over its first minute, and judges nothing.
 */
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { loadNodePty } from "../../../packages/sytui/test/pty/node-pty-test-helper.mjs";
import { createProbeResponder } from "../../../packages/sytui/src/testing-kitty-responder.ts";
import { appEnv } from "../pty-latency/screen.mjs";
import { growthPerEvent, rowCost, memoryFailures } from "./figures.mjs";

const ROOT = fileURLToPath(new URL("../../../", import.meta.url));
const GEOMETRY = { cols: 150, rows: 45, cellPixelWidth: 9, cellPixelHeight: 19 };
const ROWS = [200, 1200];
const EVENTS_PER_PAGE = 10;
const SPINNER_SECONDS = [2, 5, 10, 20, 30, 45, 60];

const lines = (file) => (existsSync(file) ? readFileSync(file, "utf8").trim().split("\n") : []);
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** A page click, then pointer moves over that page, then Tab presses. */
function soakEvent(index, pages) {
  const turn = index % EVENTS_PER_PAGE;
  if (turn === 0) {
    const row = pages[(index / EVENTS_PER_PAGE) % pages.length];
    return `\x1b[<0;5;${row}M\x1b[<0;5;${row}m`;
  }
  return turn < 7 ? `\x1b[<35;${40 + turn * 12};${8 + turn * 4}M` : "\t";
}

async function start({ command, route, env, dir, settleMs = 20_000 }) {
  const heapFile = join(dir, "heap");
  const mallocFile = join(dir, "malloc");
  for (const file of [heapFile, mallocFile]) rmSync(file, { force: true });
  const flags = ["--expose-gc", "--import", join(ROOT, "scripts/bench/memory/collect.mjs")];
  const terminal = (await loadNodePty()).spawn(process.execPath, [...flags, ...command], {
    name: "xterm-256color",
    cols: GEOMETRY.cols,
    rows: GEOMETRY.rows,
    cwd: ROOT,
    env: appEnv({
      TERM: "xterm-kitty",
      LD_PRELOAD: join(dir, "malloc.so"),
      SYTUI_BENCH_HEAP: heapFile,
      SYTUI_BENCH_MALLOC: mallocFile,
      ...env,
    }),
  });
  const responder = createProbeResponder(GEOMETRY);
  let lastOutput = performance.now();
  let exited = false;
  terminal.onData((data) => {
    lastOutput = performance.now();
    const reply = route === "kitty" ? responder.feed(data) : "";
    if (reply !== "") terminal.write(reply);
  });
  terminal.onExit(() => {
    exited = true;
  });
  const settle = async (quietMs, limitMs) => {
    const began = performance.now();
    while (performance.now() - Math.max(lastOutput, began) < quietMs) {
      if (exited) throw new Error(`${command.join(" ")} exited during the run`);
      if (performance.now() - began > limitMs) return;
      await pause(2);
    }
  };
  const sample = async () => {
    await settle(200, 2000);
    const before = lines(heapFile).length;
    process.kill(terminal.pid, "SIGUSR2");
    while (lines(heapFile).length === before) {
      if (exited) throw new Error(`${command.join(" ")} exited during a collection`);
      await pause(20);
    }
    const { at, heap, external, rss } = JSON.parse(lines(heapFile).at(-1));
    for (;;) {
      const own = lines(mallocFile).findLast((line) => line.startsWith(`${terminal.pid} `));
      const [, time, inUse, free] = (own ?? "").split(" ").map(Number);
      if (time > at) return { heap, external, inUse, free, rss };
      await pause(50);
    }
  };
  await settle(1000, settleMs);
  return { terminal, settle, sample, stop: () => terminal.kill("SIGKILL") };
}

async function soak({ route, tours, pages, dir, env }) {
  const app = await start({ command: ["showcase/dist/main.js", "button"], route, dir, env });
  const samples = [];
  try {
    const perTour = EVENTS_PER_PAGE * pages.length;
    for (let index = 1; index <= tours * perTour; index += 1) {
      app.terminal.write(soakEvent(index - 1, pages));
      await app.settle(12, 120);
      if (index % perTour === 0) samples.push({ events: index, ...(await app.sample()) });
    }
  } finally {
    app.stop();
  }
  return samples;
}

async function rows({ route, dir }) {
  const samples = [];
  for (const count of ROWS) {
    const command = ["scripts/bench/pty-latency/fixtures/rows.mjs"];
    const app = await start({ command, route, dir, env: { SYTUI_BENCH_ITEMS: String(count) } });
    try {
      samples.push({ rows: count, ...(await app.sample()) });
    } finally {
      app.stop();
    }
  }
  return samples;
}

/** `resident` is read before the collection, as a process monitor sees the app. */
async function spinner({ route, dir }) {
  const command = ["scripts/bench/pty-latency/fixtures/spinner.mjs"];
  const began = performance.now();
  // A spinner never falls silent, so the start must not wait for that.
  const app = await start({ command, route, dir, settleMs: 1000 });
  const samples = [];
  try {
    for (const seconds of SPINNER_SECONDS) {
      await pause(seconds * 1000 - (performance.now() - began));
      const status = readFileSync(`/proc/${app.terminal.pid}/status`, "utf8");
      const resident = Number(/^VmRSS:\s+(\d+)/mu.exec(status)?.[1]) * 1024;
      samples.push({ seconds, resident, ...(await app.sample()) });
    }
  } finally {
    app.stop();
  }
  return samples;
}

async function main() {
  const { values } = parseArgs({
    options: {
      route: { type: "string", default: "cell" },
      tours: { type: "string", default: "40" },
      pages: { type: "string", default: "7,8,9,10,13,14,15" },
      "rows-only": { type: "boolean", default: false },
      "soak-only": { type: "boolean", default: false },
      "spinner-only": { type: "boolean", default: false },
      json: { type: "string" },
    },
  });
  if (process.platform !== "linux") {
    process.stdout.write("memory: nothing was measured: it needs Linux with glibc\n");
    return;
  }
  const dir = mkdtempSync(join(os.tmpdir(), "sytui-memory-"));
  const { route } = values;
  const result = {};
  try {
    const source = join(ROOT, "scripts/bench/memory/malloc.c");
    const built = spawnSync(
      "cc",
      ["-shared", "-fPIC", "-pthread", "-o", join(dir, "malloc.so"), source],
      { encoding: "utf8" },
    );
    if (built.status !== 0) throw new Error(`cc failed: ${built.stderr}`);
    if (values["spinner-only"]) {
      result.spinner = await spinner({ route, dir });
      for (const sample of result.spinner) process.stdout.write(`${JSON.stringify(sample)}\n`);
      if (values.json !== undefined) writeFileSync(values.json, JSON.stringify(result, null, 2));
      return;
    }
    if (!values["soak-only"]) {
      result.rows = await rows({ route, dir });
      result.bytesPerRow = rowCost(result.rows);
    }
    if (!values["rows-only"]) {
      const pages = values.pages.split(",").map(Number);
      result.soak = await soak({ route, dir, tours: Number(values.tours), pages });
      result.heapPerEvent = growthPerEvent(result.soak, "heap");
      result.nativePerEvent = growthPerEvent(result.soak, "inUse");
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  const { bytesPerRow, heapPerEvent, nativePerEvent } = result;
  const figures = { route, bytesPerRow, heapPerEvent, nativePerEvent };
  process.stdout.write(`memory: ${JSON.stringify(figures)}\n`);
  if (values.json !== undefined) writeFileSync(values.json, JSON.stringify(result, null, 2));
  const failures = memoryFailures(result);
  for (const failure of failures) process.stdout.write(`memory: ${failure}\n`);
  process.exitCode = failures.length === 0 ? 0 : 1;
}

await main();
