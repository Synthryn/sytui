/**
 * How the showcase answers trackpad scrolling in a real PTY: per-frame scroll offsets, bytes and
 * image commands of single steps, 4 ms bursts, and macOS-like momentum that runs past a limit.
 *
 * usage (after `pnpm run build && pnpm --dir showcase run build`):
 *   node scripts/bench/pty-latency/trackpad.mjs [--page table] [--bursts 5] [--verbose]
 *
 * A frame is one synchronized update (`CSI ? 2026 h` .. `CSI ? 2026 l`). The offset of a frame is
 * how far the text under the pointer moved since the gesture began, found by matching screen lines
 * against the previous frame. Exits 1 when a gesture's offsets reverse against its direction or a
 * frame is written after the limit was reached, a lone notch does not move three rows, a gesture away
 * from a limit draws nothing, or the page asked for is not on screen.
 */
/* oxlint-disable no-control-regex -- the probes match raw terminal escape sequences */
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { loadNodePty } from "../../../packages/sytui/test/pty/node-pty-test-helper.mjs";
import { createProbeResponder } from "../../../packages/sytui/src/testing-kitty-responder.ts";
import { appEnv, createScreen } from "./screen.mjs";

const ROOT = fileURLToPath(new URL("../../../", import.meta.url));
const COLS = 169;
const ROWS = 54;
const PAGE = { column: 90, row: 25, left: 42, right: 166 };
const SIDEBAR = { column: 8, row: 25, left: 1, right: 28 };
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
// Rows one notch of a wheel moves; the engine default.
const NOTCH_ROWS = 3;

// Waits until the app has written nothing for `ms`, so late frames stay with their own gesture.
// A page that animates never goes quiet, so the wait ends after `maxMs`.
async function quiet(session, ms, maxMs = 10_000) {
  const start = performance.now();
  while (performance.now() - Math.max(session.lastData, start) < ms) {
    if (session.exit !== null)
      throw new Error(
        `the showcase exited (code ${session.exit.exitCode}, signal ${session.exit.signal})`,
      );
    if (performance.now() - start >= maxMs) return;
    await sleep(20);
  }
}

/** Where each line that occurs once sits; -1 for a repeated line. */
function once(lines) {
  const rows = new Map();
  lines.forEach((line, row) => {
    if (line.trim().length >= 4) rows.set(line, rows.has(line) ? -1 : row);
  });
  return rows;
}

/** Rows the content moved up between two frames, voted by the lines that occur once in both. */
function shiftBetween(before, after) {
  const from = once(before);
  const votes = new Map();
  for (const [line, row] of once(after)) {
    const previous = from.get(line);
    if (row >= 0 && previous !== undefined && previous >= 0)
      votes.set(previous - row, (votes.get(previous - row) ?? 0) + 1);
  }
  // Chrome inside the sampled columns never moves, so a moving majority needs more than a tie.
  let best = null;
  for (const [shift, count] of votes)
    if (best === null || count > best.count || (count === best.count && shift !== 0))
      best = { shift, count };
  return best === null ? null : best.shift;
}

const wheel = (button, at) => `\x1b[<${button};${at.column};${at.row}M`;
const UP = 64;
const DOWN = 65;

// Seeded, so two runs send the same gesture.
function random(seed) {
  let state = seed;
  return () => {
    state = (state * 1664525 + 1013904223) % 4294967296;
    return state / 4294967296;
  };
}

/**
 * A macOS-like fling: reports start `firstGapMs` apart and thin out to 40 ms as momentum decays.
 * `noise` and `reverse` are the rates of horizontal (66/67) and opposite-direction reports, as a
 * finger leaving the pad produces.
 */
function momentum({ button, at, count, firstGapMs = 8, noise = 0, reverse = 0 }) {
  const next = random(7);
  const events = [];
  for (let index = 0; index < count; index += 1) {
    const gapMs = firstGapMs + (40 - firstGapMs) * (index / Math.max(1, count - 1)) ** 2;
    events.push({ send: wheel(button, at), gapMs });
    const roll = next();
    if (roll < noise) events.push({ send: wheel(roll < noise / 2 ? 66 : 67, at), gapMs: 1 });
    else if (roll < noise + reverse)
      events.push({ send: wheel(button === UP ? DOWN : UP, at), gapMs: 1 });
  }
  return events;
}

const steady = (button, at, count, gapMs) =>
  Array.from({ length: count }, () => ({ send: wheel(button, at), gapMs }));

async function launch(page) {
  const nodePty = await loadNodePty();
  const responder = createProbeResponder({
    cols: COLS,
    rows: ROWS,
    cellPixelWidth: 17,
    cellPixelHeight: 37,
  });
  const terminal = nodePty.spawn(process.execPath, ["showcase/dist/main.js"], {
    cols: COLS,
    rows: ROWS,
    cwd: ROOT,
    env: appEnv({ TERM: "xterm-256color", CI: "" }),
  });
  const screen = createScreen(COLS, ROWS);
  const session = { terminal, screen, frames: [], bytes: 0, graphics: 0, lastData: 0, exit: null };
  terminal.onExit((exit) => (session.exit = exit));
  terminal.onData((data) => {
    session.lastData = performance.now();
    session.bytes += data.length;
    session.graphics += (data.match(/\x1b_G/gu) ?? []).length;
    screen.feed(data, () => {
      session.frames.push({
        at: performance.now(),
        bytes: session.bytes,
        graphics: session.graphics,
        screen: null,
      });
      session.bytes = 0;
      session.graphics = 0;
    });
    // The grid a frame left behind is read once its chunk is replayed.
    for (const frame of session.frames)
      frame.screen ??= {
        page: screen.lines(PAGE.left, PAGE.right),
        sidebar: screen.lines(SIDEBAR.left, SIDEBAR.right),
      };
    const reply = responder.feed(data);
    if (reply !== "") terminal.write(reply);
  });
  // A loaded machine paints late, and a page name typed before the first paint is lost.
  await quiet(session, 1500);
  terminal.write(`${page}\r`);
  await quiet(session, 1500);
  // Headings are drawn as pictures; the demo source below them is cell text and names the component.
  const demo = new RegExp(`<${page.replaceAll("-", "")}\\b`, "iu");
  if (!screen.lines(PAGE.left, PAGE.right).some((line) => demo.test(line)))
    throw new Error(`the ${page} page is not on screen`);
  return session;
}

/**
 * Sends `events` and reports the frames they caused. `direction` is the sign the offsets must
 * keep (-1 up, 1 down); `region` names the columns whose text follows the gesture.
 */
async function gesture(session, { label, events, direction, region = "page" }) {
  await quiet(session, 700);
  const before = {
    page: session.screen.lines(PAGE.left, PAGE.right),
    sidebar: session.screen.lines(SIDEBAR.left, SIDEBAR.right),
  };
  session.frames = [];
  session.bytes = 0;
  session.graphics = 0;
  const start = performance.now();
  for (const event of events) {
    session.terminal.write(event.send);
    if (event.gapMs > 0) await sleep(event.gapMs);
  }
  const sentMs = performance.now() - start;
  await quiet(session, 900);
  const frames = session.frames;
  const offsets = [];
  let offset = 0;
  let previous = before;
  for (const frame of frames) {
    const shift = shiftBetween(previous[region], frame.screen[region]);
    offset = shift === null ? Number.NaN : offset + shift;
    offsets.push(offset);
    previous = frame.screen;
  }
  const reversals = offsets.filter(
    (value, index) => (value - (offsets[index - 1] ?? 0)) * direction < 0,
  ).length;
  // Frames that repeat the offset before them: nothing under the pointer moved.
  const still = offsets.filter((value, index) => value === (offsets[index - 1] ?? 0)).length;
  return {
    label,
    events: events.length,
    sentMs,
    frames: frames.length,
    bytes: frames.reduce((sum, frame) => sum + frame.bytes, 0),
    graphics: frames.reduce((sum, frame) => sum + frame.graphics, 0),
    firstMs: frames.length === 0 ? 0 : frames[0].at - start,
    lastMs: frames.length === 0 ? 0 : frames.at(-1).at - start,
    offsets,
    reversals,
    still,
    unknown: offsets.filter((value) => Number.isNaN(value)).length,
  };
}

function report(result, verbose) {
  const line =
    `${result.label}: ${result.events} events in ${result.sentMs.toFixed(0)} ms -> ${result.frames} frames, ` +
    `${result.bytes} bytes, ${result.graphics} image commands, first ${result.firstMs.toFixed(0)} ms, last ${result.lastMs.toFixed(0)} ms, ` +
    `reversals ${result.reversals}, still ${result.still}${result.unknown > 0 ? `, unmatched ${result.unknown}` : ""}`;
  console.log(
    verbose || result.reversals > 0 ? `${line}\n    offsets ${result.offsets.join(" ")}` : line,
  );
}

const median = (values) =>
  values.toSorted((left, right) => left - right)[Math.floor(values.length / 2)] ?? 0;

async function main() {
  const { values } = parseArgs({
    options: {
      page: { type: "string", default: "table" },
      bursts: { type: "string", default: "5" },
      verbose: { type: "boolean", default: false },
    },
  });
  const bursts = Number(values.bursts);
  const session = await launch(values.page);
  const results = [];
  const run = async (spec) => {
    const result = await gesture(session, spec);
    report(result, values.verbose);
    results.push(result);
    return result;
  };
  const top = (at) =>
    run({ label: "(reset to the top)", events: steady(UP, at, 80, 1), direction: -1 });

  await run({
    label: "limit: 20 up at the top, 2 ms apart",
    events: steady(UP, PAGE, 20, 2),
    direction: -1,
  });
  const steps = [];
  const burstsDown = [];
  for (let index = 0; index < bursts; index += 1) {
    steps.push(
      await run({ label: "step: one down", events: steady(DOWN, PAGE, 1, 0), direction: 1 }),
    );
    steps.push(await run({ label: "step: one up", events: steady(UP, PAGE, 1, 0), direction: -1 }));
  }
  for (let index = 0; index < bursts; index += 1) {
    burstsDown.push(
      await run({
        label: "burst: 40 down, 4 ms apart",
        events: steady(DOWN, PAGE, 40, 4),
        direction: 1,
      }),
    );
    await run({
      label: "burst: 60 up past the top, 4 ms apart",
      events: steady(UP, PAGE, 60, 4),
      direction: -1,
    });
  }
  const limits = [];
  const fling = async (label, down, up, region = "page") => {
    const at = region === "page" ? PAGE : SIDEBAR;
    await run({
      label: `${label}: approach`,
      events: steady(DOWN, at, down, 8),
      direction: 1,
      region,
    });
    limits.push(
      await run({
        label: `${label}: fling up past the top`,
        events: up(at),
        direction: -1,
        region,
      }),
    );
  };
  await fling("momentum", 30, (at) => momentum({ button: UP, at, count: 70 }));
  await fling("momentum + horizontal reports", 30, (at) =>
    momentum({ button: UP, at, count: 70, noise: 0.3 }),
  );
  await fling("momentum + reverse reports", 30, (at) =>
    momentum({ button: UP, at, count: 70, noise: 0.15, reverse: 0.15 }),
  );
  await fling("short momentum", 6, (at) =>
    momentum({ button: UP, at, count: 40, firstGapMs: 12, noise: 0.2 }),
  );
  await fling(
    "sidebar momentum",
    20,
    (at) => momentum({ button: UP, at, count: 60, noise: 0.2 }),
    "sidebar",
  );
  // Keyboard focus moves to a control in the page while the wheel keeps arriving.
  await run({ label: "focus + wheel: approach", events: steady(DOWN, PAGE, 30, 8), direction: 1 });
  limits.push(
    await run({
      label: "focus + wheel: Tab during a fling up",
      events: momentum({ button: UP, at: PAGE, count: 70 }).flatMap((event, index) =>
        index === 10 || index === 20 ? [event, { send: "\t", gapMs: 1 }] : [event],
      ),
      direction: -1,
    }),
  );
  await top(PAGE);
  const atLimit = await run({
    label: "limit: 60 momentum reports at the top",
    events: momentum({ button: UP, at: PAGE, count: 60, noise: 0.3 }),
    direction: -1,
  });

  // A notched wheel: ten notches from the top, at several speeds.
  const notched = [];
  for (const gapMs of [200, 100, 50, 40, 33, 30, 16, 8]) {
    await top(PAGE);
    const result = await run({
      label: `notched wheel: 10 notches down, ${gapMs} ms apart`,
      events: steady(DOWN, PAGE, 10, gapMs),
      direction: 1,
    });
    notched.push({ gapMs, rows: result.offsets.at(-1) ?? 0, frames: result.frames });
  }

  session.terminal.kill("SIGINT");
  await sleep(300);
  const failures = judge({ results, steps, burstsDown, limits, atLimit, notched });
  process.exit(failures.length > 0 ? 1 : 0);
}

/** Prints the summary line and every failed expectation. */
function judge({ results, steps, burstsDown, limits, atLimit, notched }) {
  // Opposite-direction reports are real input: the page follows them, so they do not fail the run.
  const reversals = results
    .filter((result) => !result.label.includes("reverse reports"))
    .reduce((sum, result) => sum + result.reversals, 0);
  const summary = {
    stepMs: {
      median: Math.round(median(steps.map((step) => step.lastMs))),
      max: Math.round(Math.max(...steps.map((step) => step.lastMs))),
    },
    burstLastMs: burstsDown.map((burst) => Math.round(burst.lastMs)),
    burstFrames: burstsDown.map((burst) => burst.frames),
    burstBytes: burstsDown.map((burst) => burst.bytes),
    limitBytes: results[0].bytes + atLimit.bytes,
    reversals,
    stillFramesInFlings: limits.reduce((sum, result) => sum + result.still, 0),
    notched,
  };
  console.log(JSON.stringify(summary));
  const failures = [
    ...steps
      .filter((step) => Math.abs(step.offsets.at(-1) ?? 0) !== NOTCH_ROWS)
      .map((step) => `${step.label} moved ${step.offsets.at(-1) ?? 0} rows, not ${NOTCH_ROWS}`),
    ...results
      .filter(
        (result) =>
          result.frames === 0 && !result.label.includes("limit") && !result.label.startsWith("("),
      )
      .map((result) => `${result.label} drew no frame`),
    // Notches this far apart are never merged, so each one counts.
    ...notched
      .filter(({ gapMs, rows }) => gapMs >= 100 && rows !== 10 * NOTCH_ROWS)
      .map(({ gapMs, rows }) => `10 notches ${gapMs} ms apart moved ${rows} rows`),
    ...(reversals > 0 ? [`${reversals} reversals`] : []),
    ...(summary.limitBytes > 0 ? [`${summary.limitBytes} bytes written at a limit`] : []),
  ];
  for (const failure of failures) console.error(`trackpad: ${failure}`);
  return failures;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await main();
