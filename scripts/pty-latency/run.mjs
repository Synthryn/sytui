#!/usr/bin/env node
/**
 * Input-to-output latency of a terminal app in a real PTY (design C2 5.1).
 *
 * usage: node scripts/pty-latency/run.mjs --scenario showcase-tab|showcase-page|leaf-2000|leaf-2000-direct
 *          [--route cell|kitty] [--keys N] [--budget p50=33,p95=50] [--cols N --rows N]
 *
 * The route is chosen by the terminal, not by env: `kitty` answers DA1, CSI 14t/16t,
 * DECRQM, CPR, OSC colour and Kitty `a=q` probes, `cell` never answers.
 * Steps are `{at, when, send|resize|signal, quiet, wait, measure}` (seconds); `at` counts from
 * the previous step, `when` is a regex over the output so far, `output` requires output since the previous
 * step, `quiet` is output silence required before the step, `wait` bounds those conditions.
 * Measures the app + PTY boundary only, not a terminal emulator's parse/render time.
 */
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { loadNodePty } from "../../examples/sytui-pty-smoke/test/node-pty-test-helper.mjs";
import { createProbeResponder } from "./probes.mjs";
import { checkBudget, measureBursts, parseBudget, summarize } from "./stats.mjs";

const ROOT = fileURLToPath(new URL("../../", import.meta.url));
const BURST_GAP_MS = 50;
const KEY_QUIET_S = 0.2;
const click = (row) => `\x1b[<0;5;${row}M\x1b[<0;5;${row}m`;

/** Each scenario: app command, a regex that marks the first frame, and a per-key `send` generator. */
const SCENARIOS = {
  "showcase-tab": {
    command: ["examples/sytui-showcase/dist/main.js"],
    ready: "SyTUI showcase",
    key: () => "\t",
  },
  // Alternate the "Actions" and "Forms" sidebar rows at 150x45.
  "showcase-page": {
    command: ["examples/sytui-showcase/dist/main.js"],
    ready: "SyTUI showcase",
    key: (index) => click(index % 2 === 0 ? 10 : 13),
  },
  "leaf-2000": {
    command: ["scripts/pty-latency/fixtures/leaf-2000.mjs"],
    ready: "keys: ",
    key: () => "j",
  },
  "leaf-2000-direct": {
    command: ["scripts/pty-latency/fixtures/leaf-2000-direct.mjs"],
    ready: "keys: ",
    key: () => "j",
  },
};

const round = (summary) =>
  summary === null
    ? null
    : Object.fromEntries(
        Object.entries(summary).map(([key, value]) => [key, Math.round(value * 10) / 10]),
      );

export function buildSteps(scenario, keys) {
  return [
    // Probes may time out before the first frame (cell route), so wait for the frame itself.
    { at: 0, when: scenario.ready, quiet: 1, wait: 15 },
    ...Array.from({ length: keys }, (_, index) => ({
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

async function runSteps({ terminal, steps, silent, geometry }) {
  const nodePtyChunks = [];
  const responder = createProbeResponder(geometry);
  const start = performance.now();
  const now = () => performance.now() - start;
  let seen = "";
  let lastOutput = 0;
  let exited = false;
  terminal.onData((data) => {
    lastOutput = now();
    nodePtyChunks.push({ ms: lastOutput, bytes: Buffer.byteLength(data) });
    seen = (seen + data).slice(-4096);
    if (!silent) {
      const reply = responder.feed(data);
      if (reply !== "") terminal.write(reply);
    }
  });
  terminal.onExit(() => {
    exited = true;
  });
  const sends = [];
  let lastStep = 0;
  for (const step of steps) {
    const earliest = lastStep + (step.at ?? 0) * 1000;
    const latest = earliest + (step.wait ?? Infinity) * 1000;
    for (;;) {
      if (exited) break;
      const elapsed = now();
      const ready =
        elapsed >= earliest &&
        (!step.output || lastOutput > lastStep) &&
        (step.when === undefined || new RegExp(step.when, "u").test(seen)) &&
        elapsed - Math.max(lastOutput, lastStep) >= (step.quiet ?? 0) * 1000;
      if (ready || elapsed >= latest) break;
      await new Promise((resolve) => setTimeout(resolve, 2));
    }
    if (exited) break;
    lastStep = now();
    if (step.send !== undefined) {
      if (step.measure) sends.push(lastStep);
      terminal.write(step.send);
    } else if (step.resize !== undefined) terminal.resize(...step.resize);
    else if (step.signal !== undefined) terminal.kill(step.signal);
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
  return { chunks: nodePtyChunks, sends, cleanExit: exited };
}

export async function measure({
  scenarioName,
  route,
  keys,
  cols,
  rows,
  cellPixelWidth,
  cellPixelHeight,
}) {
  const scenario = SCENARIOS[scenarioName];
  if (scenario === undefined) throw new Error(`unknown scenario: ${scenarioName}`);
  if (route !== "cell" && route !== "kitty") throw new Error(`unknown route: ${route}`);
  const nodePty = await loadNodePty();
  if (nodePty === null) throw new Error("node-pty is unavailable");
  const terminal = nodePty.spawn(process.execPath, scenario.command, {
    cols,
    rows,
    cwd: ROOT,
    env: { ...process.env, TERM: "xterm-kitty", COLORTERM: "truecolor", NO_COLOR: "" },
  });
  const { chunks, sends, cleanExit } = await runSteps({
    terminal,
    steps: buildSteps(scenario, keys),
    silent: route === "cell",
    geometry: { cols, rows, cellPixelWidth, cellPixelHeight },
  });
  const samples = measureBursts(chunks, sends, BURST_GAP_MS);
  const column = (name) => samples.map((sample) => sample[name]).filter((value) => value !== null);
  return {
    scenario: scenarioName,
    route,
    startupFirstByteMs: chunks[0] === undefined ? null : Math.round(chunks[0].ms * 10) / 10,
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
  });
  const violations = checkBudget(report, budget);
  process.stdout.write(
    `${JSON.stringify(violations.length > 0 ? { ...report, violations } : report)}\n`,
  );
  process.exitCode = violations.length > 0 ? 1 : 0;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await main();
