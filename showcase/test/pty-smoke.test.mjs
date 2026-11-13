import assert from "node:assert/strict";
import process from "node:process";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { test } from "node:test";
import { createTerminalModel } from "./terminal-model.mjs";
import { createProbeResponder } from "../../scripts/bench/pty-latency/probes.mjs";
import { loadGuardedNodePty } from "../../packages/sytui/test/pty/node-pty-test-helper.mjs";

const ROOT = fileURLToPath(new URL("../", import.meta.url));
const COLUMNS = 80;
const ROWS = 32;
const { COMPONENT_DOCS } = await import("sytui/_internal/docs");
const { componentThemeCss } = await import("sytui");
const nodePty = await loadGuardedNodePty();

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const count = (text, part) => text.split(part).length - 1;
const ALT_ON = "\u001b[?1049h";
const ALT_OFF = "\u001b[?1049l";
const skip = nodePty === null ? "node-pty unavailable" : false;

/** The showcase on a pseudo-terminal, with the screen model and a few helpers. */
function launch(env = {}, responder = null) {
  const terminal = nodePty.spawn(process.execPath, [join("dist", "main.js")], {
    cols: COLUMNS,
    rows: ROWS,
    cwd: ROOT,
    env: { ...process.env, TERM: "xterm-256color", ...env },
    name: "xterm-256color",
  });
  const model = createTerminalModel(COLUMNS, ROWS);
  const session = { terminal, model, output: "" };
  terminal.onData((chunk) => {
    session.output += chunk;
    model.replay(chunk);
    // A terminal that answers capability probes, which is what selects the Kitty route.
    const reply = responder?.feed(chunk) ?? "";
    if (reply !== "") terminal.write(reply);
  });
  const exited = new Promise((resolve) => terminal.onExit(resolve));
  const screen = () => model.snapshot().join("\n");
  const until = async (text) => {
    for (let i = 0; i < 300; i += 1) {
      if (screen().includes(text)) return;
      await wait(100);
    }
    throw new Error(`never showed ${text}: ${screen()}`);
  };
  const keys = async (sequence) => {
    for (const key of sequence) {
      terminal.write(key);
      await wait(150);
    }
  };
  /** Click `text` where it is on screen. */
  const click = async (text) => {
    await until(text);
    const rows = model.snapshot();
    const row = rows.findIndex((line) => line.includes(text));
    const column = rows[row].indexOf(text) + 1;
    terminal.write(`\u001b[<0;${column + 1};${row + 1}M\u001b[<0;${column + 1};${row + 1}m`);
  };
  /** Wheel the page down until `text` is on screen, then click it. */
  const scrollAndClick = async (text) => {
    terminal.write("\u001b[<65;60;15M".repeat(300));
    await until(text);
    await wait(1500);
    const rows = model.snapshot();
    const row = rows.findIndex((line) => line.includes(text));
    const column = rows[row].indexOf(text) + 1;
    terminal.write(`\u001b[<0;${column + 1};${row + 1}M\u001b[<0;${column + 1};${row + 1}m`);
  };
  const quit = async () => {
    terminal.write("\u0003");
    return exited;
  };
  return {
    ...session,
    get output() {
      return session.output;
    },
    screen,
    until,
    keys,
    click,
    scrollAndClick,
    quit,
    exited,
  };
}

const sgr = (code, column, row, release = false) =>
  `\u001b[<${code};${column};${row}${release ? "m" : "M"}`;

/**
 * A seeded stream of input: clicks, wheel, hover, drag, keys, typing and resizes, the mix that
 * once ended the process with a stale reference or a refused commit. Returns the next write.
 */
function storm(seed, terminal) {
  let state = seed;
  let columns = COLUMNS;
  let rows = ROWS;
  const random = () => {
    state ^= state << 13;
    state >>>= 0;
    state ^= state >>> 17;
    state ^= state << 5;
    state >>>= 0;
    return state / 0x1_0000_0000;
  };
  const pick = (n) => Math.floor(random() * n);
  const click = (column, row) => sgr(0, column, row) + sgr(0, column, row, true);
  const actions = [
    () => click(3 + pick(20), 3 + pick(rows - 4)),
    () => click(30 + pick(Math.max(1, columns - 32)), 3 + pick(rows - 4)),
    () => click(columns - 1 - pick(30), 1),
    () => sgr(64 + pick(2), 50, 15).repeat(1 + pick(30)),
    () => sgr(64 + pick(2), 5, 15).repeat(1 + pick(30)),
    () => Array.from({ length: 20 }, () => sgr(35, 1 + pick(columns), 1 + pick(rows))).join(""),
    () => "\t".repeat(1 + pick(6)),
    () => "\u001b[Z".repeat(1 + pick(4)),
    () => ["\u001b[A", "\u001b[B", "\u001b[C", "\u001b[D"][pick(4)].repeat(1 + pick(12)),
    () => "\r",
    () => " ",
    () => "\u001b",
    () => ["but", "sel", "tab", "cal", "dia", "men", "x", "zz"][pick(8)],
    () => "\u007f".repeat(1 + pick(4)),
    () =>
      sgr(0, 40, 10) +
      Array.from({ length: 10 }, (_, n) => sgr(32, 40 + n * 3, 10 + n)).join("") +
      sgr(0, 70, 20, true),
    () => {
      columns = 40 + pick(140);
      rows = 12 + pick(40);
      terminal.resize(columns, rows);
      return "";
    },
  ];
  return { next: () => actions[pick(actions.length)](), pause: () => 10 + pick(60) };
}

const osc52 = (text) => `\u001b]52;c;${Buffer.from(text).toString("base64")}\u0007`;

void test(
  "renders the docs, opens a page from the filter and exits cleanly",
  { timeout: 40_000, skip },
  async () => {
    const app = launch();
    await app.until("SyTUI showcase");
    await app.until("Actions");
    await app.keys(["s", "l", "\r"]);
    await app.until("Picks a number or a range");
    // The source sits under the live example, with its Copy button beside it.
    await app.click("Copy");
    await app.until("Copied");
    const source = COMPONENT_DOCS.find((doc) => doc.slug === "slider")?.source;
    assert.ok(source, "the Slider doc has a source");
    assert.ok(app.output.includes(osc52(source)), "Copy emits the exact OSC 52 sequence");
    const { exitCode } = await app.quit();
    assert.equal(exitCode, 0);
    assert.ok(app.output.includes(ALT_ON) && app.output.includes(ALT_OFF));
  },
);

void test(
  "stays up when a second mouse button goes down before the first is released",
  { timeout: 40_000, skip },
  async () => {
    // The cell route shows where the button is; the screen model cannot read the Kitty route.
    const plain = launch();
    await plain.until("Cancel");
    const rows = plain.screen().split("\n");
    const row = rows.findIndex((line) => line.includes("Cancel"));
    const column = rows[row].indexOf("Cancel") + 2;
    assert.equal((await plain.quit()).exitCode, 0);

    const app = launch(KITTY_ENV, kittyTerminal());
    const ended = { event: null };
    app.terminal.onExit((event) => {
      ended.event = event;
    });
    await wait(3000);
    // Left down, right down, right up, left up on the button: the second press arrives while
    // the first contact is still down and is dropped.
    app.terminal.write(
      sgr(0, column, row + 1) +
        sgr(2, column, row + 1) +
        sgr(2, column, row + 1, true) +
        sgr(0, column, row + 1, true),
    );
    await wait(600);
    // The page is still live: it takes a filter and a quit like before.
    await app.keys(["s", "l", "\r"]);
    await wait(600);
    assert.equal(ended.event, null, "the app ended: " + app.output.slice(-600));
    assert.equal((await app.quit()).exitCode, 0);
  },
);

void test(
  "the token editor exports the @theme block over OSC 52",
  { timeout: 40_000, skip },
  async () => {
    const app = launch();
    await app.until("Actions");
    await app.keys(["t", "o", "k", "e", "n", "\r"]);
    await app.until("Pick a token and change its colour");
    await app.scrollAndClick("Copy @theme");
    await app.until("Copied the @theme block");
    assert.ok(
      app.output.includes(osc52(componentThemeCss())),
      "Copy @theme emits the default theme block",
    );
    assert.equal((await app.quit()).exitCode, 0);
  },
);

void test(
  "the renderer switch restarts on the cell route and keeps the page",
  { timeout: 60_000, skip },
  async () => {
    const app = launch();
    await app.until("Actions");
    await app.keys(["s", "e", "t", "t", "i", "n", "g", "s", "\r"]);
    await app.until("How you appear");
    const header = app
      .screen()
      .split("\n")
      .findIndex((line) => line.includes("kitty"));
    assert.ok(header >= 0, "the header shows the renderer switch");
    const line = app.screen().split("\n")[header];
    const column = line.indexOf("cell") + 2;
    app.terminal.write(`\u001b[<0;${column};${header + 1}M\u001b[<0;${column};${header + 1}m`);
    for (let i = 0; i < 300 && count(app.output, ALT_ON) < 2; i += 1) await wait(100);
    assert.equal(count(app.output, ALT_ON), 2, "the app restarted in a new terminal session");
    assert.equal(count(app.output, ALT_OFF), 1, "the first session restored the terminal");
    await app.until("How you appear");
    await app.until("Your full name");
    assert.equal((await app.quit()).exitCode, 0);
    assert.equal(count(app.output, ALT_OFF), 2);
  },
);

const kittyTerminal = () =>
  createProbeResponder({ cols: COLUMNS, rows: ROWS, cellPixelWidth: 9, cellPixelHeight: 19 });
const KITTY_ENV = { TERM: "xterm-kitty", COLORTERM: "truecolor" };
// `SYTUI_STORM_SEED` runs another storm, to hunt for a failure the fixed seeds do not reach.
const seedOr = (fallback) => Number(process.env.SYTUI_STORM_SEED ?? fallback);
const STORMS = [
  { route: "cell", env: {}, seed: seedOr(7), responder: () => null, graphics: false },
  { route: "kitty", env: KITTY_ENV, seed: seedOr(11), responder: kittyTerminal, graphics: true },
];
for (const { route, env, seed, responder, graphics } of STORMS) {
  void test(
    `survives a seeded storm of clicks, wheel, keys, typing and resizes on the ${route} route`,
    { timeout: 90_000, skip },
    async () => {
      const app = launch(env, responder());
      await app.until("Actions");
      const ended = { event: null };
      app.terminal.onExit((event) => {
        ended.event = event;
      });
      const input = storm(seed, app.terminal);
      for (let step = 0; step < 300 && ended.event === null; step += 1) {
        const data = input.next();
        if (data !== "") app.terminal.write(data);
        await wait(input.pause());
      }
      await wait(1500);
      assert.equal(ended.event, null, "the app ended during the storm: " + app.output.slice(-2000));
      assert.equal(app.output.includes("\u001b_G"), graphics, "Kitty image commands on the wire");
      assert.equal((await app.quit()).exitCode, 0);
    },
  );
}

void test(
  "keeps its colours when the terminal is resized while it starts",
  { timeout: 40_000, skip },
  async () => {
    const app = launch({ COLORTERM: "truecolor", NO_COLOR: "" });
    // The colour depth is settled as the first frame is drawn. A resize every millisecond,
    // each to a size not used just before, leaves the terminal changing right at that moment.
    for (let i = 0; i < 5000 && !app.screen().includes("SyTUI showcase"); i += 1) {
      app.terminal.resize(COLUMNS + (i % 40), ROWS + (i % 10));
      await wait(1);
    }
    app.terminal.resize(COLUMNS, ROWS);
    await app.until("Actions");
    const { exitCode } = await app.quit();
    assert.ok(count(app.output, "48;2;") > 0, "the frames carry background colours");
    assert.ok(count(app.output, "38;2;") > 0, "the frames carry foreground colours");
    assert.equal(exitCode, 0);
  },
);

/**
 * The showcase process under the pseudo-terminal. `terminal.pid` is the guardian that owns the
 * pty; a signal sent there is answered by the guardian, which kills the app after half a second
 * whatever the app does.
 */
function appPid(guardian) {
  const rows = execFileSync("ps", ["-axo", "pid=,ppid=,command="], { encoding: "utf8" })
    .split("\n")
    .map((line) => /^\s*(\d+)\s+(\d+)\s+(.*)$/u.exec(line))
    .filter((match) => match !== null)
    .map((match) => ({ pid: Number(match[1]), parent: Number(match[2]), command: match[3] }));
  const parents = new Map(rows.map((row) => [row.pid, row.parent]));
  const under = (pid) => {
    for (let at = pid, hops = 0; at !== undefined && hops < 16; at = parents.get(at), hops += 1) {
      if (at === guardian) return true;
    }
    return false;
  };
  // The guardian's own command line names the script too: the app is the innermost match.
  const named = rows.filter(
    (row) => row.command.includes(join("dist", "main.js")) && under(row.pid),
  );
  const app = named.find((row) => !named.some((other) => other.parent === row.pid));
  assert.ok(app, "the showcase process is running under the pseudo-terminal");
  return app.pid;
}

function alive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

/** Milliseconds until the process was gone, or null when it outlived the wait. */
async function gone(pid, withinMs) {
  const started = performance.now();
  while (performance.now() - started < withinMs) {
    if (!alive(pid)) return Math.round(performance.now() - started);
    await wait(10);
  }
  return alive(pid) ? null : withinMs;
}

for (const signal of ["SIGTERM", "SIGHUP"]) {
  void test(`restores the terminal and ends on ${signal}`, { timeout: 40_000, skip }, async () => {
    const app = launch();
    await app.until("Actions");
    const pid = appPid(app.terminal.pid);
    const before = app.output.length;
    // Sent to the app itself, so nothing but its own handler can end it.
    process.kill(pid, signal);
    const ended = await gone(pid, 2000);
    if (ended === null) process.kill(pid, "SIGKILL");
    assert.notEqual(ended, null, `the app handles ${signal} and exits within two seconds`);
    await Promise.race([app.exited, wait(2000)]);
    assert.ok(app.output.slice(before).includes(ALT_OFF), "it leaves the alternate screen first");
  });
}
