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
 * frame is written after the limit was reached.
 */
// The patterns match terminal control sequences on purpose.
/* oxlint-disable no-control-regex -- the probes match raw terminal escape sequences */
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { loadNodePty } from "../../../packages/sytui/test/pty/node-pty-test-helper.mjs";
import { createProbeResponder } from "./probes.mjs";

const ROOT = fileURLToPath(new URL("../../../", import.meta.url));
const COLS = 169;
const ROWS = 54;
const PAGE = { column: 90, row: 25, left: 42, right: 166 };
const SIDEBAR = { column: 8, row: 25, left: 1, right: 28 };
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** The text grid of a Kitty-route frame stream: cursor moves, erase display and printed text. */
export function createScreen(cols, rows) {
  const grid = Array.from({ length: rows }, () => Array.from({ length: cols }, () => " "));
  let row = 0;
  let column = 0;
  let saved = [0, 0];
  let pending = "";
  // One token per match: APC/OSC strings, CSI sequences, DECSC/DECRC, or one printed character.
  const token =
    /\x1b[_\]][^\x1b\x07]*(?:\x1b\\|\x07)|\x1b\[([?>=]?)([0-9;:]*)([ -/]*[@-~])|\x1b([78])|[^\x1b]/gsu;
  const csi = (prefix, params, final, onFrame) => {
    const values = params.split(";").map((value) => (value === "" ? 0 : Number(value)));
    if (final === "H")
      [row, column] = [Math.max(1, values[0] ?? 1) - 1, Math.max(1, values[1] ?? 1) - 1];
    else if (final === "C") column += Math.max(1, values[0] ?? 1);
    else if (final === "J") for (const line of grid) line.fill(" ");
    else if (final === "l" && prefix === "?" && values.includes(2026)) onFrame();
  };
  return {
    /** Replays `text`; `onFrame` runs at the end of each synchronized update. */
    feed(text, onFrame) {
      const data = pending + text;
      // Keep an unfinished escape sequence for the next chunk.
      const cut = data.lastIndexOf("\x1b");
      const complete =
        cut >= 0 &&
        !/^(?:\x1b[_\]][^\x1b\x07]*(?:\x1b\\|\x07)|\x1b\[[?>=]?[0-9;:]*[ -/]*[@-~]|\x1b[78])/su.test(
          data.slice(cut),
        ) &&
        !data.slice(cut).startsWith("\x1b\\");
      const usable = complete ? data.slice(0, apcStart(data, cut)) : data;
      pending = data.slice(usable.length);
      for (const match of usable.matchAll(token)) {
        if (match[3] !== undefined) csi(match[1], match[2], match[3], onFrame);
        else if (match[4] === "7") saved = [row, column];
        else if (match[4] === "8") [row, column] = saved;
        else if (match[0].length <= 2 && match[0] >= " ") {
          const line = grid[row];
          if (line !== undefined && column < cols) line[column] = match[0];
          column += 1;
        }
      }
    },
    lines: (left, right) => grid.map((line) => line.slice(left, right).join("").trimEnd()),
  };
}

/** Where the unfinished sequence that ends `data` begins: an open APC/OSC string, else the last ESC. */
function apcStart(data, lastEscape) {
  const open = Math.max(data.lastIndexOf("\x1b_"), data.lastIndexOf("\x1b]"));
  if (open < 0) return lastEscape;
  const closed = data.indexOf("\x1b\\", open + 2);
  return closed < 0 ? open : lastEscape;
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
export function shiftBetween(before, after) {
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

/** Deterministic noise so two runs send the same gesture. */
function random(seed) {
  let state = seed;
  return () => {
    state = (state * 1664525 + 1013904223) % 4294967296;
    return state / 4294967296;
  };
}

/**
 * A macOS-like fling: reports of `button` start `firstGapMs` apart and thin out to `lastGapMs`
 * while momentum decays. `noise` mixes in horizontal reports (66/67) and, with `reverse`, single
 * opposite-direction reports, as a finger leaving the pad produces.
 */
export function momentum({
  button,
  at,
  count,
  firstGapMs = 8,
  lastGapMs = 40,
  noise = 0,
  reverse = 0,
  seed = 7,
}) {
  const next = random(seed);
  const events = [];
  for (let index = 0; index < count; index += 1) {
    const gapMs = firstGapMs + (lastGapMs - firstGapMs) * (index / Math.max(1, count - 1)) ** 2;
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
    env: {
      ...process.env,
      NODE_ENV: "production",
      TERM: "xterm-256color",
      COLORTERM: "truecolor",
      NO_COLOR: "",
      CI: "",
    },
  });
  const screen = createScreen(COLS, ROWS);
  const session = { terminal, screen, frames: [], bytes: 0, graphics: 0 };
  terminal.onData((data) => {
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
  await sleep(2500);
  terminal.write(`${page}\r`);
  await sleep(1500);
  return session;
}

/**
 * Sends `events` and reports the frames they caused. `direction` is the sign the offsets must
 * keep (-1 up, 1 down); `region` names the columns whose text follows the gesture.
 */
async function gesture(session, { label, events, direction, region = "page" }) {
  await sleep(700);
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
  await sleep(900);
  const frames = session.frames;
  const offsets = [];
  let offset = 0;
  let previous = before;
  for (const frame of frames) {
    const shift =
      frame.screen === null ? null : shiftBetween(previous[region], frame.screen[region]);
    offset = shift === null ? Number.NaN : offset + shift;
    offsets.push(offset);
    previous = frame.screen ?? previous;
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

  session.terminal.kill("SIGINT");
  await sleep(300);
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
  };
  console.log(JSON.stringify(summary));
  process.exit(reversals > 0 || summary.limitBytes > 0 ? 1 : 0);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await main();
