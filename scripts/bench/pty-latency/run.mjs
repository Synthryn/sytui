#!/usr/bin/env node
/**
 * Input-to-output latency of a terminal app in a real PTY (design C2 5.1).
 *
 * usage: node scripts/bench/pty-latency/run.mjs --scenario showcase-tab|showcase-page|showcase-idle|showcase-wheel|showcase-trackpad|showcase-hover|showcase-arrow|leaf-2000|leaf-2000-direct
 *          |list-10k|feed-10k|document-2000|document-5000|counter|startup|select-spam|colorarea-drag|shared-element-swap|keyrepeat-text-field|animation-spin|animation-transition|animation-transition-slow-link [--route cell|kitty] [--keys N] [--budget p50=33,p95=50] [--cols N --rows N]
 *          [--idle SECONDS] [--profile] [--reply-delay-ms N]
 *
 * Besides latency it reports the first complete frame (the end of the output burst holding
 * the ready marker), RSS (MB after startup, after the scenario, and the maximum) and, with
 * `--idle`, the app's CPU use over that many idle seconds after startup. With `--profile` the
 * app runs under `SYTUI_PROFILE` and `frame` summarises the `total_ms` of its keypress frames:
 * state change -> applied native commit (JS render/commit/lowering plus native apply, style,
 * layout, composition and output), unlike `firstByte`, which stops at the first output byte.
 *
 * The route is chosen by the terminal, not by env: `kitty` answers DA1, CSI 14t/16t,
 * DECRQM, CPR, OSC colour and Kitty `a=q` probes, `cell` never answers.
 * Steps are `{at, when, send|resize|signal, quiet, wait, measure}` (seconds); `at` counts from
 * the previous step, `when` is a regex over the output so far, `output` requires output since the previous
 * step, `quiet` is output silence required before the step, `wait` bounds those conditions.
 * Measures the app + PTY boundary only, not a terminal emulator's parse/render time.
 */
import { spawn, spawnSync } from "node:child_process";
import { copyFileSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import os from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { loadNodePty } from "../../../packages/sytui/test/pty/node-pty-test-helper.mjs";
import { createProbeResponder } from "./probes.mjs";
import { checkBudget, inputFrameTotals, measureBursts, parseBudget, summarize } from "./stats.mjs";

const ROOT = fileURLToPath(new URL("../../../", import.meta.url));
const BURST_GAP_MS = 50;
const KEY_QUIET_S = 0.2;
const FRAME_SPLIT_MS = 5;
const ESC = String.fromCodePoint(27);
/** The whole write of one caret blink edge: hide the cursor, or park and show it. */
const CARET_BLINK_EDGE = new RegExp(
  `^(?:${ESC}\\[\\?25l|${ESC}\\[\\d+;\\d+H${ESC}\\[\\?25h)$`,
  "u",
);
const clickAt = (column, row) => `\x1b[<0;${column};${row}M\x1b[<0;${column};${row}m`;
const click = (row) => clickAt(5, row);
/** The showcase title is shaped pixel text on the Kitty route, so its first frame is also marked by its first graphics command. */
const SHOWCASE_READY = `SyTUI showcase|${ESC}_G`;

/** Each scenario: app command, a regex that marks the first frame, and a per-key `send` generator. */
const SCENARIOS = {
  "showcase-tab": {
    command: ["showcase/dist/main.js"],
    ready: SHOWCASE_READY,
    key: () => "\t",
  },
  // Alternate the "Button" and "Link" sidebar rows (7 and 8, under the top bar and the "Actions"
  // heading) at 150x45. The Button page shows a pending button, whose spinner keeps turning.
  "showcase-page": {
    command: ["showcase/dist/main.js"],
    ready: SHOWCASE_READY,
    key: (index) => click(index % 2 === 0 ? 7 : 8),
  },
  // A page with nothing animated: what the showcase costs standing still. Tab moves focus.
  "showcase-idle": {
    command: ["showcase/dist/main.js", "link"],
    ready: SHOWCASE_READY,
    key: () => "\t",
  },
  // Pointer parity with the keyboard scenarios: the wheel over the page (down, then back up),
  // and the pointer moving down the sidebar one row at a time (hover restyles a row).
  "showcase-wheel": {
    command: ["showcase/dist/main.js"],
    ready: SHOWCASE_READY,
    key: (index) => `\x1b[<${index % 8 < 4 ? 65 : 64};60;20M`,
  },
  // A trackpad flick: forty wheel reports per step, down then back up.
  "showcase-trackpad": {
    command: ["showcase/dist/main.js"],
    ready: SHOWCASE_READY,
    key: (index) => `\x1b[<${index % 2 === 0 ? 65 : 64};60;20M`.repeat(40),
  },
  "showcase-hover": {
    command: ["showcase/dist/main.js"],
    ready: SHOWCASE_READY,
    key: (index) => `\x1b[<35;5;${7 + (index % 10)}M`,
  },
  // R-46 interaction scenarios. Key repeat: a held key arrives as bursts of one byte per repeat in a
  // single read, so each step types ten characters at once into the demo text field (focused by a click at 150x45).
  "keyrepeat-text-field": {
    command: ["showcase/dist/main.js", "text-field"],
    ready: SHOWCASE_READY,
    key: (index) => (index === 0 ? clickAt(80, 15) : "a".repeat(10)),
  },
  // Select spam: click the select button open (column 80, row 18 at 150x45 on the Kitty route), then move through the list back and
  // forth over the three options, one arrow press a step (two down, two up).
  "select-spam": {
    command: ["showcase/dist/main.js", "select"],
    ready: SHOWCASE_READY,
    key: (index) => (index === 0 ? clickAt(80, 18) : (index - 1) % 4 < 2 ? "\x1b[B" : "\x1b[A"),
  },
  // Colour area drag: press on the plane, then motion reports of a pointer sweeping across it
  // in one read (a fast drag), alternating direction over the plane (columns 72-98, row 18 at 150x45). Column/row are 1-based cells.
  "colorarea-drag": {
    command: ["showcase/dist/main.js", "color-area"],
    ready: SHOWCASE_READY,
    key: (index) => {
      const sweep = Array.from({ length: 27 }, (_, step) => {
        const column = (index % 2 === 0 ? step : 26 - step) + 72;
        return `\x1b[<32;${column};18M`;
      }).join("");
      return index === 0 ? `\x1b[<0;72;18M${sweep}` : sweep;
    },
  },
  // Arrow keys inside the sidebar, two Tabs from the search field.
  "showcase-arrow": {
    command: ["showcase/dist/main.js"],
    ready: SHOWCASE_READY,
    key: (index) => (index === 0 ? "\t\t" : index % 12 < 6 ? "\x1b[B" : "\x1b[A"),
  },
  // Smallest reference app, run through the bundled `@synthryn/sytui` entry (cold start, idle, RSS).
  counter: {
    command: ["scripts/bench/pty-latency/fixtures/counter.mjs"],
    ready: "count: ",
    key: () => "j",
  },
  // A styled app on a snapshot file, the way a packed client starts: first-frame cost with the Tailwind snapshot warm.
  startup: {
    command: ["scripts/bench/pty-latency/fixtures/startup.mjs"],
    ready: "startup: ready",
    key: () => "j",
  },
  "leaf-2000": {
    command: ["scripts/bench/pty-latency/fixtures/leaf-2000.mjs"],
    ready: "keys: ",
    key: () => "j",
  },
  "leaf-2000-direct": {
    command: ["scripts/bench/pty-latency/fixtures/leaf-2000-direct.mjs"],
    ready: "keys: ",
    key: () => "j",
  },
  // Frame pacing: a running animation is held for `animate` seconds and its frame intervals measured.
  "animation-spin": {
    command: ["scripts/bench/pty-latency/fixtures/animation.mjs"],
    ready: "animation: ready",
    env: { SYTUI_BENCH_ANIMATION: "spin" },
    animate: 6,
  },
  "animation-transition": {
    command: ["scripts/bench/pty-latency/fixtures/animation.mjs"],
    ready: "animation: ready",
    env: { SYTUI_BENCH_ANIMATION: "transition" },
    animate: 6,
  },
  // The same transition on an ssh route: the engine paces its frames at the slow-link interval.
  "animation-transition-slow-link": {
    command: ["scripts/bench/pty-latency/fixtures/animation.mjs"],
    ready: "animation: ready",
    env: { SYTUI_BENCH_ANIMATION: "transition", SSH_TTY: "/dev/pts/0" },
    animate: 6,
  },
  // Shared element transition: click Swap (row 17, column 73 at 150x45 on the Kitty route), which glides the square over 400 ms.
  "shared-element-swap": {
    command: ["showcase/dist/main.js", "shared-element-transition"],
    ready: SHOWCASE_READY,
    key: () => clickAt(73, 17),
  },
  // 10,000-message transcript opened at its tail: wheel up through the history and back, twelve reports a step.
  "feed-10k": {
    command: ["scripts/bench/pty-latency/fixtures/feed-10k.mjs"],
    ready: "msg 9999",
    key: (index) => `\x1b[<${index % 40 < 20 ? 64 : 65};60;20M`.repeat(12),
  },
  // 5,000-line document mounted whole and followed to its end: each key appends to the last line.
  "document-5000": {
    command: ["scripts/bench/pty-latency/fixtures/document-5000.mjs"],
    ready: "tail",
    key: () => "j",
  },
  "document-2000": {
    command: ["scripts/bench/pty-latency/fixtures/document-5000.mjs"],
    ready: "tail",
    env: { SYTUI_BENCH_LINES: "2000" },
    key: () => "j",
  },
  // 10,000-row windowed list: ArrowDown x30, PageDown x30, then End/Home jumps.
  "list-10k": {
    command: ["scripts/bench/pty-latency/fixtures/list-10k.mjs"],
    ready: "Item 0",
    key: (index) =>
      index < 30 ? "\x1b[B" : index < 60 ? "\x1b[6~" : index % 2 === 0 ? "\x1b[F" : "\x1b[H",
  },
};

const round = (summary) =>
  summary === null
    ? null
    : Object.fromEntries(
        Object.entries(summary).map(([key, value]) => [key, Math.round(value * 10) / 10]),
      );

/** Process RSS (MB) and cumulative CPU seconds; `null` once the process is gone. */
export function sampleProcess(pid) {
  const rssKb = residentKb(pid);
  if (!Number.isFinite(rssKb)) return null;
  return { rssMb: rssKb / 1024, cpuSeconds: cpuSeconds(pid) };
}

// The CI image has no `ps`, so Linux reads VmRSS from /proc.
function residentKb(pid) {
  if (process.platform !== "linux")
    return Number.parseInt(
      spawnSync("ps", ["-o", "rss=", "-p", String(pid)], { encoding: "utf8" }).stdout,
      10,
    );
  try {
    return Number(/^VmRSS:\s+(\d+) kB$/mu.exec(readFileSync(`/proc/${pid}/status`, "utf8"))?.[1]);
  } catch {
    return Number.NaN;
  }
}

function cpuSeconds(pid) {
  if (process.platform === "linux") {
    // Fields after the parenthesised comm: utime and stime are the 12th and 13th (clock ticks of 10 ms).
    const stat = readFileSync(`/proc/${pid}/stat`, "utf8");
    const fields = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
    return (Number(fields[11]) + Number(fields[12])) / 100;
  }
  // macOS: `ps` only has whole seconds; `top` TIME+ has 10 ms resolution.
  const top = spawnSync("top", ["-l", "1", "-pid", String(pid), "-stats", "time"], {
    encoding: "utf8",
  }).stdout;
  return parseCpuTime(top.trim().split("\n").at(-1));
}

/** Seconds in `[[dd-]hh:]mm:ss[.ss]`. */
export function parseCpuTime(text) {
  const match = /^\s*(?:(\d+)-)?(?:(\d+):)?(\d+):(\d+(?:\.\d+)?)\s*$/u.exec(text);
  if (match === null) throw new Error(`unrecognised cputime: ${text}`);
  const [, days = 0, hours = 0, minutes, seconds] = match;
  return ((Number(days) * 24 + Number(hours)) * 60 + Number(minutes)) * 60 + Number(seconds);
}

/**
 * Time of the first complete frame: the end of the output burst (no gap of `gapMs` or more)
 * that contains the ready marker, at chunk index `readyChunk`. `null` when it never appeared.
 */
export function frameEnd(chunks, readyChunk, gapMs) {
  if (readyChunk < 0) return null;
  let last = chunks[readyChunk];
  for (const chunk of chunks.slice(readyChunk + 1)) {
    if (chunk.ms - last.ms >= gapMs) break;
    last = chunk;
  }
  return last.ms;
}

/**
 * Milliseconds between successive frames inside `[start, end]`: a frame is a run of output chunks
 * with less than `FRAME_SPLIT_MS` between them (one frame arrives in back-to-back PTY reads).
 */
export function frameIntervals(chunks, start, end, splitMs = FRAME_SPLIT_MS) {
  const starts = [];
  let previous = -Infinity;
  for (const chunk of chunks) {
    if (chunk.ms >= start && chunk.ms <= end && chunk.ms - previous >= splitMs)
      starts.push(chunk.ms);
    previous = chunk.ms;
  }
  return starts.slice(1).map((ms, index) => ms - starts[index]);
}

export function buildSteps(scenario, keys, idleSeconds = 0) {
  return [
    // Probes may time out before the first frame (cell route), so wait for the frame itself.
    // A running animation never goes quiet, so its first step waits for the marker alone.
    {
      at: 0,
      when: scenario.ready,
      quiet: scenario.animate === undefined ? 1 : 0,
      wait: 15,
    },
    ...(idleSeconds > 0 ? [{ at: 0, idle: idleSeconds }] : []),
    ...(scenario.animate === undefined ? [] : [{ at: 0, hold: scenario.animate }]),
    ...Array.from({ length: scenario.animate === undefined ? keys : 0 }, (_, index) => ({
      at: 0.05,
      output: true,
      quiet: KEY_QUIET_S,
      wait: 3,
      send: scenario.key(index),
      measure: true,
    })),
    { at: 0.05, quiet: 0.5, wait: 5, signal: "SIGINT" },
  ];
}

async function runSteps({ terminal, steps, silent, geometry, readyMarker, replyDelayMs }) {
  const nodePtyChunks = [];
  const responder = createProbeResponder(geometry);
  const start = performance.now();
  const now = () => performance.now() - start;
  let seen = "";
  let lastOutput = 0;
  let exited = false;
  let readySeen = false;
  let readyChunk = -1;
  const readyPattern = new RegExp(readyMarker, "u");
  terminal.onData((data) => {
    // A focused text caret blinks on its own twice a second; that is not an answer to input.
    if (CARET_BLINK_EDGE.test(data)) return;
    lastOutput = now();
    nodePtyChunks.push({ ms: lastOutput, bytes: Buffer.byteLength(data) });
    seen = (seen + data).slice(-4096);
    if (!readySeen && readyPattern.test(seen)) {
      readySeen = true;
      readyChunk = nodePtyChunks.length - 1;
    }
    if (!silent) {
      const reply = responder.feed(data);
      if (reply !== "") setTimeout(() => terminal.write(reply), replyDelayMs);
    }
  });
  terminal.onExit(() => {
    exited = true;
  });
  const sends = [];
  const processSamples = {
    startup: null,
    end: null,
    max: 0,
    idleCpuPercent: null,
  };
  const record = (sample) => {
    if (sample !== null) processSamples.max = Math.max(processSamples.max, sample.rssMb);
    return sample;
  };
  let lastStep = 0;
  let holdStart = null;
  let holdEnd = null;
  for (const step of steps) {
    const earliest = lastStep + (step.at ?? 0) * 1000;
    const latest = earliest + (step.wait ?? Infinity) * 1000;
    for (;;) {
      if (exited) break;
      const elapsed = now();
      const ready =
        elapsed >= earliest &&
        (!step.output || lastOutput > lastStep) &&
        (step.when === undefined ||
          (step.when === readyMarker ? readySeen : new RegExp(step.when, "u").test(seen))) &&
        elapsed - Math.max(lastOutput, lastStep) >= (step.quiet ?? 0) * 1000;
      if (ready || elapsed >= latest) break;
      await new Promise((resolve) => setTimeout(resolve, 2));
    }
    if (exited) break;
    lastStep = now();
    // The first step waits for the first frame, so this is the post-startup sample. A running
    // animation scenario skips it: sampling the child right at its first frame ended it (macOS).
    if (!steps.some((candidate) => candidate.hold !== undefined))
      processSamples.startup ??= record(sampleProcess(terminal.pid));
    if (step.hold !== undefined) {
      holdStart = now();
      await new Promise((resolve) => setTimeout(resolve, step.hold * 1000));
      holdEnd = now();
      lastStep = holdEnd;
    } else if (step.idle !== undefined) {
      const before = processSamples.startup;
      const began = now();
      await new Promise((resolve) => setTimeout(resolve, step.idle * 1000));
      const after = record(sampleProcess(terminal.pid));
      if (before !== null && after !== null)
        processSamples.idleCpuPercent =
          ((after.cpuSeconds - before.cpuSeconds) / ((now() - began) / 1000)) * 100;
      lastStep = now();
    } else if (step.signal !== undefined) {
      // Sample before the signal: an exited child reads as 0 KB.
      processSamples.end = record(sampleProcess(terminal.pid));
      terminal.kill(step.signal);
    } else if (step.send !== undefined) {
      if (step.measure) sends.push(lastStep);
      terminal.write(step.send);
    } else if (step.resize !== undefined) terminal.resize(...step.resize);
  }
  const deadline = now() + 5000;
  await new Promise((resolve) => {
    const poll = setInterval(() => {
      if (!exited && now() < deadline) return;
      clearInterval(poll);
      resolve();
    }, 10);
  });
  if (!exited) terminal.kill("SIGKILL");
  return {
    chunks: nodePtyChunks,
    sends,
    cleanExit: exited,
    readyChunk,
    processSamples,
    hold: holdStart === null ? null : { start: holdStart, end: holdEnd },
  };
}

function spawnSpinners(count) {
  return Array.from({ length: count }, () =>
    spawn(process.execPath, ["-e", "for(;;);"], { stdio: "ignore" }),
  );
}

export async function measure({
  scenarioName,
  route,
  keys,
  cols,
  rows,
  cellPixelWidth,
  cellPixelHeight,
  idleSeconds = 0,
  profile = false,
  warm = false,
  replyDelayMs = 0,
}) {
  const scenario = SCENARIOS[scenarioName];
  if (scenario === undefined) throw new Error(`unknown scenario: ${scenarioName}`);
  if (route !== "cell" && route !== "kitty") throw new Error(`unknown route: ${route}`);
  const nodePty = await loadNodePty();
  if (nodePty === null) throw new Error("node-pty is unavailable");
  // Profiled runs time whole frames (state change to applied commit) from the app's own records.
  const profileDir = profile ? mkdtempSync(join(os.tmpdir(), "sytui-pty-profile-")) : null;
  const profileFile = profileDir === null ? null : join(profileDir, "profile.jsonl");
  const terminal = nodePty.spawn(process.execPath, scenario.command, {
    cols,
    rows,
    cwd: ROOT,
    env: {
      ...process.env,
      // D-38: measure the React production build, as releases run.
      NODE_ENV: "production",
      TERM: "xterm-kitty",
      COLORTERM: "truecolor",
      NO_COLOR: "",
      ...scenario.env,
      ...(profileFile === null ? {} : { SYTUI_PROFILE: `file=${profileFile}` }),
    },
  });
  // After an idle gap the cores are asleep and the first work runs several times slower; spinning
  // helpers keep them awake, so a warm run times the app and a cold run times the wake-up too.
  const helpers = warm ? spawnSpinners(os.availableParallelism() <= 4 ? 1 : 2) : [];
  let measured;
  try {
    measured = await runSteps({
      terminal,
      readyMarker: scenario.ready,
      steps: buildSteps(scenario, keys, idleSeconds),
      silent: route === "cell",
      replyDelayMs,
      geometry: { cols, rows, cellPixelWidth, cellPixelHeight },
    });
  } finally {
    for (const helper of helpers) helper.kill("SIGKILL");
  }
  const { chunks, sends, cleanExit, readyChunk, processSamples, hold } = measured;
  let frame = null;
  if (profileDir !== null) {
    try {
      // `SYTUI_BENCH_KEEP_PROFILE=path` keeps the per-frame records for stage-by-stage reading.
      if (process.env.SYTUI_BENCH_KEEP_PROFILE)
        copyFileSync(profileFile, process.env.SYTUI_BENCH_KEEP_PROFILE);
      frame = round(summarize(inputFrameTotals(readFileSync(profileFile, "utf8"))));
    } catch {
      frame = null;
    } finally {
      rmSync(profileDir, { recursive: true, force: true });
    }
  }
  const firstFrameMs = frameEnd(chunks, readyChunk, BURST_GAP_MS);
  const samples = measureBursts(chunks, sends, BURST_GAP_MS);
  const column = (name) => samples.map((sample) => sample[name]).filter((value) => value !== null);
  return {
    scenario: scenarioName,
    route,
    warm,
    startupFirstByteMs: chunks[0] === undefined ? null : Math.round(chunks[0].ms * 10) / 10,
    firstFrameMs: firstFrameMs === null ? null : Math.round(firstFrameMs * 10) / 10,
    idleCpuPercent:
      processSamples.idleCpuPercent === null
        ? null
        : Math.round(processSamples.idleCpuPercent * 100) / 100,
    rssMb: {
      startup: processSamples.startup && Math.round(processSamples.startup.rssMb * 10) / 10,
      end: processSamples.end && Math.round(processSamples.end.rssMb * 10) / 10,
      max: processSamples.max === 0 ? null : Math.round(processSamples.max * 10) / 10,
    },
    frame,
    cpuMsPerKey:
      processSamples.startup === null || processSamples.end === null || sends.length === 0
        ? null
        : Math.round(
            ((processSamples.end.cpuSeconds - processSamples.startup.cpuSeconds) * 1e4) /
              sends.length,
          ) / 10,
    frameInterval:
      hold === null ? null : round(summarize(frameIntervals(chunks, hold.start, hold.end))),
    firstByte: round(summarize(column("firstMs"))),
    burstEnd: round(summarize(column("burstEndMs"))),
    bytes: chunks.reduce((total, chunk) => total + chunk.bytes, 0),
    keysSent: sends.length,
    keysAnswered: column("firstMs").length,
    cleanExit,
  };
}

async function main() {
  const { values } = parseArgs({
    options: {
      scenario: { type: "string", default: "showcase-tab" },
      route: { type: "string", default: "kitty" },
      keys: { type: "string", default: "30" },
      budget: { type: "string" },
      cols: { type: "string", default: "150" },
      rows: { type: "string", default: "45" },
      idle: { type: "string", default: "0" },
      profile: { type: "boolean", default: false },
      warm: { type: "boolean", default: false },
      "reply-delay-ms": { type: "string", default: "0" },
    },
  });
  const budget = values.budget === undefined ? [] : parseBudget(values.budget);
  const report = await measure({
    scenarioName: values.scenario,
    route: values.route,
    keys: Number(values.keys),
    cols: Number(values.cols),
    rows: Number(values.rows),
    cellPixelWidth: 9,
    cellPixelHeight: 19,
    idleSeconds: Number(values.idle),
    profile: values.profile,
    warm: values.warm,
    replyDelayMs: Number(values["reply-delay-ms"]),
  });
  const violations = checkBudget(report, budget);
  process.stdout.write(
    `${JSON.stringify(violations.length > 0 ? { ...report, violations } : report)}\n`,
  );
  process.exitCode = violations.length > 0 ? 1 : 0;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await main();
