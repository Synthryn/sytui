#!/usr/bin/env node
/**
 * Input-to-output latency of a terminal app in a real PTY. Measures the app and PTY boundary only,
 * not a terminal emulator's parse and render time.
 *
 * usage: node scripts/bench/pty-latency/run.mjs [--scenario NAME] [--route cell|kitty] [--keys N]
 *          [--budget p50=33,p95=50] [--cols N] [--rows N] [--idle SECONDS] [--profile] [--warm]
 *          [--reply-delay-ms N]
 *
 * NAME is a key of `SCENARIOS`. The route is chosen by the terminal, not by env: `kitty` answers the
 * capability probes, `cell` never does. `frame` (with `--profile`) runs from state change to the
 * applied native commit, unlike `firstByte`, which stops at the first output byte. `keyToScreen` runs
 * from the key to the whole answer standing on the terminal's screen, for scenarios with `shows`.
 */
import { spawn, spawnSync } from "node:child_process";
import { copyFileSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import os from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { loadNodePty } from "../../../packages/sytui/test/pty/node-pty-test-helper.mjs";
import { createProbeResponder } from "../../../packages/sytui/src/testing-kitty-responder.ts";
import { answerStands, appEnv, createScreen } from "./screen.mjs";
import { checkBudget, inputFrameTotals, measureBursts, parseBudget, summarize } from "./stats.mjs";

const ROOT = fileURLToPath(new URL("../../../", import.meta.url));
const BURST_GAP_MS = 50;
const KEY_QUIET_S = 0.2;
const FRAME_SPLIT_MS = 5;
const ESC = String.fromCodePoint(27);
const clickAt = (column, row) => `\x1b[<0;${column};${row}M\x1b[<0;${column};${row}m`;
const SHOWCASE_READY = "Overview";

// The overview page has no sidebar: scenarios that click it start on the Button page.
const SIDEBAR_APP = ["showcase/dist/main.js", "button"];

// Sidebar rows of seven pages, each with a tag only that page's demo source shows.
const BURST_PAGES = [
  [7, "<Link"],
  [8, "<MenuTrigger"],
  [9, "<ToggleButton"],
  [10, "<Toolbar"],
  [13, "<Checkbox"],
  [14, "<GridList"],
  [15, "<ListBox "],
];

// The command-graphics transmissions and placements that put a picture on screen (not the probe queries).
const PICTURE = new RegExp(`${ESC}_G[^;${ESC}]*a=[Tp]`, "u");
// The same, or new pixels for a part of a picture that already stands.
const PICTURE_CHANGE = new RegExp(`${ESC}_G[^;${ESC}]*a=[Tpf]`, "u");

// `at(text, fixed)` is the 1-based cell where `text` stands on screen. On the Kitty route words are
// pictures, so a target also gives its cell at 150x45, unless it is a cell on both routes, and the first
// picture marks the first frame as `ready` does in text.
const SCENARIOS = {
  "showcase-tab": {
    command: SIDEBAR_APP,
    ready: SHOWCASE_READY,
    key: () => "\t",
  },
  // Alternates the "Button" and "Link" sidebar rows. The Button page has a spinner that keeps turning.
  "showcase-page": {
    command: SIDEBAR_APP,
    ready: SHOWCASE_READY,
    key: (index, at) => clickAt(...(index % 2 === 0 ? at("Link", [5, 7]) : at("Button", [5, 6]))),
  },
  // A page with nothing animated: what the showcase costs standing still.
  "showcase-idle": {
    command: ["showcase/dist/main.js", "link"],
    ready: SHOWCASE_READY,
    key: () => "\t",
  },
  "showcase-wheel": {
    command: SIDEBAR_APP,
    ready: SHOWCASE_READY,
    key: (index) => `\x1b[<${index % 8 < 4 ? 65 : 64};60;20M`,
  },
  "showcase-trackpad": {
    command: ["showcase/dist/main.js"],
    ready: SHOWCASE_READY,
    key: (index) => `\x1b[<${index % 2 === 0 ? 65 : 64};60;20M`.repeat(40),
  },
  "showcase-hover": {
    command: SIDEBAR_APP,
    ready: SHOWCASE_READY,
    key: (index) => `\x1b[<35;5;${7 + (index % 10)}M`,
  },
  // A held key arrives as several repeats in one read, so each step types ten characters at once.
  // Each step holds another key: a full field of one letter would draw the same again.
  "keyrepeat-text-field": {
    command: ["showcase/dist/main.js", "text-field"],
    ready: SHOWCASE_READY,
    key: (index, at) =>
      index === 0
        ? clickAt(...at("Ada Moreno", [60, 15]))
        : String.fromCodePoint(97 + (index % 26)).repeat(10),
  },
  "select-spam": {
    command: ["showcase/dist/main.js", "select"],
    ready: SHOWCASE_READY,
    // The first press opens the list at its trigger.
    key: (index, at) =>
      index === 0 ? clickAt(...at("Medium", [48, 20])) : index % 2 === 1 ? "\x1b[B" : "\x1b[A",
  },
  // Press on the plane left of its thumb, then each step sweeps across it in one read.
  "colorarea-drag": {
    command: ["showcase/dist/main.js", "color-area"],
    ready: SHOWCASE_READY,
    key: (index, at) => {
      const [thumb, row] = at("◆", [70, 20]);
      const sweep = Array.from({ length: 27 }, (_, step) => {
        const column = thumb - 22 + (index % 2 === 0 ? step : 26 - step);
        return `\x1b[<32;${column};${row}M`;
      }).join("");
      return index === 0 ? `\x1b[<0;${thumb - 22};${row}M${sweep}` : sweep;
    },
  },
  // Two Tabs move focus from the search field into the sidebar.
  // Seven page clicks in one second: how long until the screen settles, and how many of the pages
  // it drew on the way. No budget yet.
  // Page text is cells only on the cell route, so that route is where pages can be told apart.
  "showcase-page-burst": {
    route: "cell",
    command: SIDEBAR_APP,
    ready: SHOWCASE_READY,
    pages: BURST_PAGES,
    key: (index) => clickAt(5, BURST_PAGES[index][0]),
  },
  "showcase-arrow": {
    command: SIDEBAR_APP,
    ready: SHOWCASE_READY,
    key: (index) => (index === 0 ? "\t\t" : index % 12 < 6 ? "\x1b[B" : "\x1b[A"),
  },
  // `shows` is the text that answers a key; on the Kitty route any change of a picture does.
  echo: {
    command: ["scripts/bench/pty-latency/fixtures/echo.mjs"],
    ready: "count: ",
    key: () => "j",
    shows: (index) => `count: ${index + 1}`,
  },
  counter: {
    command: ["scripts/bench/pty-latency/fixtures/counter.mjs"],
    ready: "count: ",
    key: () => "j",
    shows: (index) => `count: ${index + 1}`,
  },
  "counter-tab": {
    command: ["scripts/bench/pty-latency/fixtures/counter-tab.mjs"],
    ready: "count",
    key: () => "j",
    shows: (index) => `${index + 1}`,
  },
  // Page clicks over SSH: a 4 Mbit/s link, 25 ms each way. Output is read no faster than the link
  // carries it, so an app that writes more than that waits, and the next answer is late.
  "ssh-page": {
    command: SIDEBAR_APP,
    ready: SHOWCASE_READY,
    env: { SSH_TTY: "/dev/pts/0" },
    link: { bytesPerSecond: 500_000, delayMs: 25 },
    key: (index, at) => clickAt(...(index % 2 === 0 ? at("Link", [5, 8]) : at("Button", [5, 7]))),
  },
  // First-frame cost with the Tailwind snapshot warm, the way a packed client starts.
  startup: {
    command: ["scripts/bench/pty-latency/fixtures/startup.mjs"],
    ready: "startup: ready",
    // The keys change nothing: this scenario is about the first frame.
    inert: true,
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
  // `animate` holds a running animation for that many seconds and measures its frame intervals.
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
  // SSH_TTY makes the engine pace frames at the slow-link interval.
  "animation-transition-slow-link": {
    command: ["scripts/bench/pty-latency/fixtures/animation.mjs"],
    ready: "animation: ready",
    env: { SYTUI_BENCH_ANIMATION: "transition", SSH_TTY: "/dev/pts/0" },
    animate: 6,
  },
  "shared-element-swap": {
    command: ["showcase/dist/main.js", "shared-element-transition"],
    ready: SHOWCASE_READY,
    // The example with the button stands below the fold of a 45-row terminal.
    rows: 60,
    key: (_, at) => clickAt(...at("Swap", [57, 45])),
  },
  "feed-10k": {
    command: ["scripts/bench/pty-latency/fixtures/feed-10k.mjs"],
    ready: "NEWEST",
    key: (index) => `\x1b[<${index % 40 < 20 ? 64 : 65};60;20M`.repeat(12),
  },
  "feed-100k": {
    command: ["scripts/bench/pty-latency/fixtures/feed-10k.mjs"],
    ready: "NEWEST",
    env: { SYTUI_BENCH_ITEMS: "100000" },
    key: (index) => `\x1b[<${index % 40 < 20 ? 64 : 65};60;20M`.repeat(12),
  },
  "store-60hz": {
    command: ["scripts/bench/pty-latency/fixtures/store-60hz.mjs"],
    ready: "store: ready",
    key: () => "j",
  },
  transition: {
    command: ["scripts/bench/pty-latency/fixtures/transition.mjs"],
    ready: "transition: ",
    key: () => "j",
  },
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
  if (process.platform === "win32") return windowsSample(pid, "WorkingSet64") / 1024;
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

function windowsSample(pid, expression) {
  const { stdout } = spawnSync(
    "powershell.exe",
    ["-NoProfile", "-Command", `(Get-Process -Id ${pid}).${expression}`],
    { encoding: "utf8" },
  );
  return Number.parseFloat(stdout);
}

function cpuSeconds(pid) {
  if (process.platform === "win32") return windowsSample(pid, "TotalProcessorTime.TotalSeconds");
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

/** End of the output burst (no gap of `gapMs` or more) that holds the ready marker, or `null`. */
export function frameEnd(chunks, readyChunk, gapMs) {
  if (readyChunk < 0) return null;
  let last = chunks[readyChunk];
  for (const chunk of chunks.slice(readyChunk + 1)) {
    if (chunk.ms - last.ms >= gapMs) break;
    last = chunk;
  }
  return last.ms;
}

// One frame arrives in back-to-back PTY reads, so chunks closer than FRAME_SPLIT_MS are one frame.
function frameIntervals(chunks, start, end) {
  const starts = [];
  let previous = -Infinity;
  for (const chunk of chunks) {
    if (chunk.ms >= start && chunk.ms <= end && chunk.ms - previous >= FRAME_SPLIT_MS)
      starts.push(chunk.ms);
    previous = chunk.ms;
  }
  return starts.slice(1).map((ms, index) => ms - starts[index]);
}

/** What marks the first frame of a scenario on `route`. */
const readyOn = (route, text) => (route === "cell" ? text : `${text}|${PICTURE.source}`);

// Times are in seconds. `at` counts from the previous step, `quiet` is the output silence required
// before a step, and `wait` bounds how long its conditions are awaited.
function buildSteps(scenario, route, keys, idleSeconds) {
  return [
    // Probes may time out before the first frame (cell route), so wait for the frame itself.
    // A running animation never goes quiet, so its first step waits for the marker alone.
    {
      at: 0,
      untilReady: true,
      quiet: scenario.animate === undefined ? 1 : 0,
      wait: 15,
    },
    ...(idleSeconds > 0 ? [{ at: 0, idle: idleSeconds }] : []),
    ...(scenario.animate === undefined ? [] : [{ at: 0, hold: scenario.animate }]),
    ...(scenario.pages === undefined
      ? Array.from({ length: scenario.animate === undefined ? keys : 0 }, (_, index) => ({
          at: 0.05,
          output: true,
          quiet: KEY_QUIET_S,
          wait: 3,
          send: (at) => scenario.key(index, at),
          shows: route === "cell" ? scenario.shows?.(index) : scenario.shows && PICTURE_CHANGE,
        }))
      : scenario.pages.map((_, index) => ({
          at: index === 0 ? 0.05 : 1 / scenario.pages.length,
          send: (at) => scenario.key(index, at),
        }))),
    // A loaded machine can be silent for a second while it renders, so a page burst also waits for
    // the last page to show.
    scenario.pages === undefined
      ? { at: 0.05, quiet: 0.5, wait: 5, signal: "SIGINT" }
      : { at: 0.05, quiet: 0.5, wait: 15, untilPage: scenario.pages.at(-1)[1], signal: "SIGINT" },
  ];
}

/** Add the tag of every page now on screen to `drawn`. */
function notePages(screen, cols, pages, drawn) {
  if (pages === undefined) return;
  const text = screen.lines(0, cols).join("\n");
  for (const [, tag] of pages) if (text.includes(tag)) drawn.add(tag);
}

/** Times from a key to the moment its answer stands on the screen that `lines` reads. */
function watchAnswers(lines) {
  const shown = [];
  let awaited = null;
  return {
    shown,
    expect: (shows, sentMs) => {
      awaited = shows === undefined ? null : { shows, sentMs, output: "" };
    },
    feed: (data, ms) => {
      if (awaited === null) return;
      awaited.output += data;
      if (!answerStands(awaited.shows, lines(), awaited.output)) return;
      shown.push(ms - awaited.sentMs);
      awaited = null;
    },
  };
}

const screenFigures = (scenario, shown) =>
  scenario.shows === undefined ? {} : { keyToScreen: round(summarize(shown)) };

/** Resolve once `done` holds, or after `timeoutMs`. */
function waitFor(done, timeoutMs) {
  const deadline = performance.now() + timeoutMs;
  return new Promise((resolve) => {
    const poll = setInterval(() => {
      if (!done() && performance.now() < deadline) return;
      clearInterval(poll);
      resolve();
    }, 10);
  });
}

/** Holds the next read back for as long as `data` takes to cross the link. */
function carry(terminal, data, { bytesPerSecond }) {
  terminal.pause();
  setTimeout(() => terminal.resume(), (Buffer.byteLength(data) / bytesPerSecond) * 1000);
}

/** `at` of a scenario's keys: where a named target stands, looked up once. */
function createTargets(screen, cols, silent) {
  const found = new Map();
  return (text, fixed) => {
    if (!silent && fixed !== undefined) return fixed;
    if (!found.has(text)) {
      const lines = screen.lines(0, cols);
      const row = lines.findIndex((line) => line.includes(text));
      if (row < 0) throw new Error(`no click target ${JSON.stringify(text)} on screen`);
      found.set(text, [lines[row].indexOf(text) + 1, row + 1]);
    }
    return found.get(text);
  };
}

/** A key reaches the app one way of the link late. */
function send(terminal, input, link) {
  if (link === undefined) terminal.write(input);
  else setTimeout(() => terminal.write(input), link.delayMs);
}

async function runSteps({
  terminal,
  steps,
  silent,
  geometry,
  readyMarker,
  pages,
  link,
  replyDelayMs,
}) {
  const drawn = new Set();
  const nodePtyChunks = [];
  const screen = createScreen(geometry.cols, geometry.rows);
  const at = createTargets(screen, geometry.cols, silent);
  const responder = createProbeResponder(geometry);
  const start = performance.now();
  const now = () => performance.now() - start;
  let seen = "";
  let lastOutput = 0;
  let exit = null;
  let signalled = false;
  let signalledAt = Infinity;
  let early = null;
  let pictured = false;
  let readyChunk = -1;
  const answers = watchAnswers(() => screen.lines(0, geometry.cols));
  const readyPattern = new RegExp(readyMarker, "u");
  terminal.onData((data) => {
    if (link !== undefined) carry(terminal, data, link);
    screen.feed(data, () => {});
    notePages(screen, geometry.cols, pages, drawn);
    pictured ||= PICTURE.test(seen.slice(-64) + data);
    lastOutput = now();
    nodePtyChunks.push({ ms: lastOutput, bytes: Buffer.byteLength(data) });
    seen = (seen + data).slice(-4096);
    if (readyChunk < 0 && readyPattern.test(seen)) readyChunk = nodePtyChunks.length - 1;
    answers.feed(data, lastOutput);
    if (!silent) {
      const reply = responder.feed(data);
      // A reply crosses the link both ways.
      const delayMs = replyDelayMs + 2 * (link?.delayMs ?? 0);
      if (reply !== "") setTimeout(() => terminal.write(reply), delayMs);
    }
  });
  terminal.onExit((status) => {
    exit = status;
  });
  const sends = [];
  const processSamples = { startup: null, end: null, max: 0, idleCpuPercent: null };
  const record = (sample) => {
    if (sample !== null) processSamples.max = Math.max(processSamples.max, sample.rssMb);
    return sample;
  };
  let lastStep = 0;
  let holdStart = null;
  let holdEnd = null;
  const animated = steps.some((step) => step.hold !== undefined);
  for (const step of steps) {
    const earliest = lastStep + step.at * 1000;
    const latest = earliest + (step.wait ?? Infinity) * 1000;
    for (;;) {
      if (exit !== null) break;
      const elapsed = now();
      const ready =
        elapsed >= earliest &&
        (!step.output || lastOutput > lastStep) &&
        (!step.untilReady || readyChunk >= 0) &&
        (!step.untilPage || drawn.has(step.untilPage)) &&
        elapsed - Math.max(lastOutput, lastStep) >= (step.quiet ?? 0) * 1000;
      if (ready || elapsed >= latest) break;
      await new Promise((resolve) => setTimeout(resolve, 2));
    }
    if (exit !== null) break;
    lastStep = now();
    // The first step waits for the first frame, so this is the post-startup sample. A running
    // animation scenario skips it: sampling the child right at its first frame ended it (macOS).
    if (!animated) processSamples.startup ??= record(sampleProcess(terminal.pid));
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
      early = exit;
      signalled = true;
      signalledAt = lastStep;
      terminal.kill(step.signal);
    } else if (step.send !== undefined) {
      answers.expect(step.shows, lastStep);
      sends.push(lastStep);
      send(terminal, step.send(at), link);
    }
  }
  await waitFor(() => exit !== null, 5000);
  const stopped = exit;
  if (stopped === null) terminal.kill("SIGKILL");
  // An exit before the signal step, including one that skipped the step.
  if (!signalled) early = stopped;
  return {
    chunks: nodePtyChunks,
    sends,
    drawnRoute: pictured ? "kitty" : "cell",
    early,
    exit: stopped,
    readyChunk,
    processSamples,
    hold: holdStart === null ? null : { start: holdStart, end: holdEnd },
    drawn,
    shown: answers.shown,
    signalledAt,
  };
}

function keepAwake(warm) {
  const count = warm ? (os.availableParallelism() <= 4 ? 1 : 2) : 0;
  return Array.from({ length: count }, () =>
    spawn(process.execPath, ["-e", "for(;;);"], { stdio: "ignore" }),
  );
}

/** Per-frame totals of the app's own profile records; removes the directory that held them. */
function readFrameTotals(dir, file) {
  try {
    // `SYTUI_BENCH_KEEP_PROFILE=path` keeps the per-frame records for stage-by-stage reading.
    if (process.env.SYTUI_BENCH_KEEP_PROFILE)
      copyFileSync(file, process.env.SYTUI_BENCH_KEEP_PROFILE);
    return round(summarize(inputFrameTotals(readFileSync(file, "utf8"))));
  } catch {
    return null;
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const tenth = (value) => (value === null ? null : Math.round(value * 10) / 10);

/** Memory and processor time of the app, as far as this platform's sampler reads them. */
function processFigures({ startup, end, max, idleCpuPercent }, keys) {
  return {
    idleCpuPercent: idleCpuPercent === null ? null : Math.round(idleCpuPercent * 100) / 100,
    startupCpuMs: startup === null ? null : Math.round(startup.cpuSeconds * 1000),
    rssMb: {
      startup: startup && tenth(startup.rssMb),
      end: end && tenth(end.rssMb),
      max: max === 0 ? null : tenth(max),
    },
    cpuMsPerKey:
      startup === null || end === null || keys === 0
        ? null
        : tenth(((end.cpuSeconds - startup.cpuSeconds) * 1000) / keys),
  };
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
  env = {},
}) {
  const scenario = SCENARIOS[scenarioName];
  if (scenario === undefined) throw new Error(`unknown scenario: ${scenarioName}`);
  route = scenario.route ?? route;
  rows = scenario.rows ?? rows;
  if (route !== "cell" && route !== "kitty") throw new Error(`unknown route: ${route}`);
  const nodePty = await loadNodePty();
  if (nodePty === null) throw new Error("node-pty is unavailable");
  // Profiled runs time whole frames (state change to applied commit) from the app's own records.
  const profileDir = profile ? mkdtempSync(join(os.tmpdir(), "sytui-pty-profile-")) : null;
  const profileFile = profileDir === null ? null : join(profileDir, "profile.jsonl");
  if (scenario.pages !== undefined) keys = scenario.pages.length;
  const terminal = nodePty.spawn(process.execPath, scenario.command, {
    cols,
    rows,
    cwd: ROOT,
    env: appEnv({
      TERM: "xterm-kitty",
      ...scenario.env,
      ...env,
      ...(profileFile === null ? {} : { SYTUI_PROFILE: `file=${profileFile}` }),
    }),
  });
  // After an idle gap the cores are asleep and the first work runs several times slower; spinning
  // helpers keep them awake, so a warm run times the app and a cold run times the wake-up too.
  const helpers = keepAwake(warm);
  let measured;
  try {
    measured = await runSteps({
      terminal,
      readyMarker: readyOn(route, scenario.ready),
      pages: scenario.pages,
      link: scenario.link,
      steps: buildSteps(scenario, route, keys, idleSeconds),
      silent: route === "cell",
      replyDelayMs,
      geometry: { cols, rows, cellPixelWidth, cellPixelHeight },
    });
  } catch (error) {
    terminal.kill("SIGKILL");
    throw error;
  } finally {
    for (const helper of helpers) helper.kill("SIGKILL");
  }
  const { chunks, sends, drawnRoute, early, exit, readyChunk, processSamples, hold, drawn } =
    measured;
  const frame = profileDir === null ? null : readFrameTotals(profileDir, profileFile);
  const firstFrameMs = frameEnd(chunks, readyChunk, BURST_GAP_MS);
  const samples = measureBursts(chunks, sends, BURST_GAP_MS);
  const column = (name) => samples.map((sample) => sample[name]).filter((value) => value !== null);
  const report = {
    scenario: scenarioName,
    route: drawnRoute,
    requestedRoute: route,
    warm,
    startupFirstByteMs: chunks[0] === undefined ? null : tenth(chunks[0].ms),
    firstFrameMs: tenth(firstFrameMs),
    ...processFigures(processSamples, sends.length),
    frame,
    frameInterval:
      hold === null ? null : round(summarize(frameIntervals(chunks, hold.start, hold.end))),
    firstByte: round(summarize(column("firstMs"))),
    ...screenFigures(scenario, measured.shown),
    burstEnd: round(summarize(column("burstEndMs"))),
    bytes: chunks.reduce((total, chunk) => total + chunk.bytes, 0),
    keysSent: sends.length,
    keysAnswered: column("firstMs").length,
    exit: exit === null ? null : { code: exit.exitCode, signal: exit.signal ?? 0 },
    cleanExit: early === null && exit !== null && exit.exitCode === 0,
  };
  const overlapping = scenario.inert || scenario.pages !== undefined;
  const expected = scenario.animate === undefined && !overlapping ? keys : 0;
  const failures = runFailures(report, { expected, early, ready: readyChunk >= 0 });
  if (scenario.pages === undefined) return { ...report, failures };
  // The exit's own output follows the SIGINT, which is sent after half a second of silence.
  const settled = chunks.findLast((chunk) => chunk.ms < measured.signalledAt);
  if (!drawn.has(scenario.pages.at(-1)[1])) failures.push("the last page clicked was not drawn");
  return {
    ...report,
    pagesDrawn: drawn.size,
    lastClickToLastByteMs: tenth(settled.ms - sends.at(-1)),
    failures,
  };
}

const ended = (status) => `code ${status.exitCode}, signal ${status.signal ?? 0}`;

/** Why a run says nothing about the app's speed; empty when it can be judged. */
export function runFailures(report, { expected, early, ready }) {
  const failures = [];
  if (early !== null) failures.push(`the app exited during the run (${ended(early)})`);
  else if (report.exit === null) failures.push("the app did not exit on SIGINT");
  else if (report.exit.code !== 0)
    failures.push(`the app exited with code ${report.exit.code}, signal ${report.exit.signal}`);
  if (!ready) failures.push("the ready marker never appeared");
  else if (report.route !== report.requestedRoute)
    failures.push(`asked for the ${report.requestedRoute} route, the app drew ${report.route}`);
  if (report.keysAnswered < 0.9 * expected)
    failures.push(`${report.keysAnswered} of ${expected} keys were answered`);
  if (report.keyToScreen !== undefined && (report.keyToScreen?.n ?? 0) < 0.9 * expected)
    failures.push(`${report.keyToScreen?.n ?? 0} of ${expected} answers stood on the screen`);
  return failures;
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
  for (const failure of report.failures) process.stderr.write(`${values.scenario}: ${failure}\n`);
  process.exitCode = violations.length > 0 || report.failures.length > 0 ? 1 : 0;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await main();
