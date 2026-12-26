import assert from "node:assert/strict";
import process from "node:process";
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, test } from "node:test";
import {
  ALT_ON,
  COLUMNS,
  drewImage,
  KITTY_ENV,
  kittyTerminal,
  launch,
  ROWS,
  skip,
} from "./pty-app.mjs";

const { COMPONENT_DOCS, completeTheme, THEMES } = await import("sytui-showcase");
const { componentThemeCss } = await import("@synthryn/sytui");

const count = (text, part) => text.split(part).length - 1;
const ALT_OFF = "\u001b[?1049l";

const sgr = (code, column, row, release = false) =>
  `\u001b[<${code};${column};${row}${release ? "m" : "M"}`;

const click = (column, row) => sgr(0, column, row) + sgr(0, column, row, true);

/**
 * A seeded stream of clicks, wheel, hover, drag, keys, typing and resizes, the mix most likely to
 * hit a stale reference or a refused commit. Returns the next write.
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
  return {
    next: () => actions[pick(actions.length)](),
    pause: () => 10 + pick(60),
  };
}

const osc52 = (text) => `\u001b]52;c;${Buffer.from(text).toString("base64")}\u0007`;

/** Every process as `{ pid, parent, command }`: from /proc where it exists (minimal CI images have no `ps`), else from `ps`. */
function processTable() {
  if (existsSync("/proc/self/stat")) {
    const rows = [];
    for (const entry of readdirSync("/proc")) {
      if (!/^\d+$/u.test(entry)) continue;
      try {
        const stat = readFileSync(`/proc/${entry}/stat`, "utf8");
        // The command name in parentheses may hold spaces: the fields follow the last ")".
        const [, parent] = stat.slice(stat.lastIndexOf(")") + 2).split(" ");
        const command = readFileSync(`/proc/${entry}/cmdline`, "utf8").replaceAll("\0", " ");
        rows.push({ pid: Number(entry), parent: Number(parent), command });
      } catch {
        // The process ended while the table was read.
      }
    }
    return rows;
  }
  return execFileSync("ps", ["-axo", "pid=,ppid=,command="], {
    encoding: "utf8",
  })
    .split("\n")
    .map((line) => /^\s*(\d+)\s+(\d+)\s+(.*)$/u.exec(line))
    .filter((match) => match !== null)
    .map((match) => ({
      pid: Number(match[1]),
      parent: Number(match[2]),
      command: match[3],
    }));
}

/**
 * The showcase process under the pseudo-terminal. `terminal.pid` is the guardian that owns the
 * pty; a signal sent there is answered by the guardian, which kills the app after half a second
 * whatever the app does.
 */
function appPid(guardian) {
  const rows = processTable();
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

// `SYTUI_TEST_STORM_SEED` runs another storm, to hunt for a failure the fixed seeds do not reach.
const seedOr = (fallback) => Number(process.env.SYTUI_TEST_STORM_SEED ?? fallback);

// Each test drives its own terminal and mostly waits, so a few share the wall clock.
void describe("showcase terminal smoke", { concurrency: 3 }, () => {
  void test(
    "renders the docs, opens a page from the filter and exits cleanly",
    { skip },
    async (t) => {
      const app = launch(t.signal);
      await app.until("SyTUI showcase");
      await app.until("Actions");
      await app.keys(["s", "l", "\r"]);
      await app.until("Picks a number or a range");
      // The source sits under the live example, with its Copy button beside it.
      // With its icon: the footer says Copy too, and is on screen before the button is.
      await app.click("◘  Copy");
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
    { skip },
    async (t) => {
      // The cell route shows where the button is; the screen model cannot read the Kitty route.
      const plain = launch(t.signal);
      await plain.until("Actions");
      // Cancel is on the Button page, which is not the start page.
      const open = ["b", "u", "t", "t", "o", "n", "\r"];
      await plain.keys(open);
      await plain.until("Cancel");
      const rows = plain.screen().split("\n");
      const row = rows.findIndex((line) => line.includes("Cancel"));
      const column = rows[row].indexOf("Cancel") + 2;
      assert.equal((await plain.quit()).exitCode, 0);

      const app = launch(t.signal, KITTY_ENV, kittyTerminal());
      const ended = { event: null };
      app.terminal.onExit((event) => {
        ended.event = event;
      });
      // Probe replies can go quiet before the first page: a click sent then presses nothing.
      await app.wrote(drewImage);
      await app.settled();
      await app.keys(open);
      await app.settled();
      // Left down, right down, right up, left up on the button: the second press arrives while
      // the first contact is still down and is dropped.
      app.terminal.write(
        sgr(0, column, row + 1) +
          sgr(2, column, row + 1) +
          sgr(2, column, row + 1, true) +
          sgr(0, column, row + 1, true),
      );
      await app.settled(0, 300);
      // The page is still live: it takes a filter and a quit like before.
      await app.keys(["s", "l", "\r"]);
      await app.settled(0, 300);
      assert.equal(ended.event, null, "the app ended: " + app.output.slice(-600));
      assert.equal((await app.quit()).exitCode, 0);
    },
  );

  void test("the token editor exports the @theme block over OSC 52", { skip }, async (t) => {
    const app = launch(t.signal);
    await app.until("Actions");
    await app.keys(["t", "o", "k", "e", "n", "\r"]);
    await app.until("Pick a token and change its colour");
    await app.scrollAndClick("Copy @theme");
    await app.until("Copied the @theme block");
    assert.ok(
      app.output.includes(osc52(componentThemeCss(completeTheme(THEMES.dark)))),
      "Copy @theme emits the dark theme block",
    );
    assert.equal((await app.quit()).exitCode, 0);
  });

  void test(
    "the renderer switch restarts on the cell route and keeps the page",
    { skip },
    async (t) => {
      // The cell route shows where the switch is; the screen model cannot read the Kitty route.
      const plain = launch(t.signal);
      await plain.until("Actions");
      const rows = plain.screen().split("\n");
      const header = rows.findIndex((line) => line.includes("kitty"));
      assert.ok(header >= 0, "the header shows the renderer switch");
      // The last letter: the button starts a little further right when it is drawn in pixels.
      const column = rows[header].indexOf("cell") + "cell".length;
      assert.equal((await plain.quit()).exitCode, 0);

      // The switch shows the route drawn: only a terminal that draws pixels can leave them.
      const app = launch(t.signal, KITTY_ENV, kittyTerminal());
      await app.wrote(drewImage);
      await app.settled();
      await app.keys(["s", "e", "t", "t", "i", "n", "g", "s", "\r"]);
      await app.settled();
      app.terminal.write(click(column, header + 1));
      await app.eventually(() =>
        assert.equal(count(app.output, ALT_ON), 2, "the app restarted in a new terminal session"),
      );
      assert.equal(count(app.output, ALT_OFF), 1, "the first session restored the terminal");
      await app.until("How you appear");
      await app.until("Your full name");
      const restarted = app.output.slice(app.output.lastIndexOf(ALT_ON));
      assert.ok(!drewImage(restarted), "the new session draws cells only");
      assert.equal((await app.quit()).exitCode, 0);
      assert.equal(count(app.output, ALT_OFF), 2);
    },
  );

  const STORMS = [
    {
      route: "cell",
      env: {},
      seed: seedOr(7),
      responder: () => null,
      graphics: false,
    },
    {
      route: "kitty",
      env: KITTY_ENV,
      seed: seedOr(11),
      responder: kittyTerminal,
      graphics: true,
    },
  ];
  for (const { route, env, seed, responder, graphics } of STORMS) {
    void test(
      `survives a seeded storm of clicks, wheel, keys, typing and resizes on the ${route} route`,
      { skip },
      async (t) => {
        const app = launch(t.signal, env, responder());
        // Sans text is pixels on the Kitty route, so the screen model has no words to wait for.
        if (graphics) {
          await app.settled();
          // The route is proven by the terminal's replies, which a loaded machine delays. Until
          // an image is drawn, a click on the renderer switch restarts the app on cells and
          // the route is never proven in this run.
          await app.wrote(drewImage);
        } else {
          await app.until("Actions");
          // Before the storm, which may switch the renderer itself.
          // The start-up questions are asked on every route; anything else belongs to an image.
          const commands = app.output.split("\u001b_G").slice(1);
          assert.deepEqual(
            commands.filter((command) => !command.split(/[;\\]/u)[0].split(",").includes("a=q")),
            [],
            "no Kitty image commands on the cell route",
          );
        }
        const ended = { event: null };
        app.terminal.onExit((event) => {
          ended.event = event;
        });
        const input = storm(seed, app.terminal);
        for (let step = 0; step < 300 && ended.event === null; step += 1) {
          const data = input.next();
          if (data !== "") app.terminal.write(data);
          await app.pace(input.pause());
        }
        // No quiet wait: the storm can leave a spinner on screen, which never stops writing.
        // The clean quit below proves the app drained the backlog alive.
        assert.equal(
          ended.event,
          null,
          "the app ended during the storm: " + app.output.slice(-2000),
        );
        assert.equal((await app.quit()).exitCode, 0);
      },
    );
  }

  void test(
    "keeps its colours when the terminal is resized while it starts",
    { skip },
    async (t) => {
      const app = launch(t.signal, { COLORTERM: "truecolor", NO_COLOR: "" });
      // The colour depth is settled as the first frame is drawn. A resize every millisecond,
      // each to a size not used just before, leaves the terminal changing right at that moment.
      for (let i = 0; !app.screen().includes("SyTUI showcase") && !t.signal.aborted; i += 1) {
        app.terminal.resize(COLUMNS + (i % 40), ROWS + (i % 10));
        await app.pace(1);
      }
      app.terminal.resize(COLUMNS, ROWS);
      await app.until("Actions");
      const { exitCode } = await app.quit();
      assert.ok(count(app.output, "48;2;") > 0, "the frames carry background colours");
      assert.ok(count(app.output, "38;2;") > 0, "the frames carry foreground colours");
      assert.equal(exitCode, 0);
    },
  );

  for (const signal of ["SIGTERM", "SIGHUP"]) {
    void test(`restores the terminal and ends on ${signal}`, { skip }, async (t) => {
      const app = launch(t.signal);
      await app.until("Actions");
      const pid = appPid(app.terminal.pid);
      const before = app.output.length;
      // Sent to the app itself, so nothing but its own handler can end it.
      process.kill(pid, signal);
      await app.eventually(() => assert.ok(!alive(pid), `the app handles ${signal} and exits`));
      await app.exited;
      assert.ok(app.output.slice(before).includes(ALT_OFF), "it leaves the alternate screen first");
    });
  }
});

// The harness reader is a node process: under load its event loop can stop for a second or
// more, and a real terminal can stall the same way. The app must wait for it, not end.
const stallReader = (milliseconds) =>
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, milliseconds);

// A suite of its own: the reader below stops this whole process, which would starve the Kitty
// probe replies of any test running beside it.
void describe("showcase terminal under a stalled reader", { concurrency: 1 }, () => {
  const ROUTES = [
    { route: "cell", env: {}, responder: () => null, graphics: false },
    { route: "kitty", env: KITTY_ENV, responder: kittyTerminal, graphics: true },
  ];
  for (const { route, env, responder, graphics } of ROUTES) {
    void test(
      `waits out a terminal that stops reading while frames pile up on the ${route} route`,
      { skip },
      async (t) => {
        const app = launch(t.signal, env, responder());
        if (graphics) {
          await app.wrote(drewImage);
          await app.settled();
        } else await app.until("Actions");
        const ended = { event: null };
        app.terminal.onExit((event) => {
          ended.event = event;
        });
        for (let round = 0; round < 3; round += 1) {
          // Scrolling and resizing force new frames into a pipe that nobody is draining.
          for (let step = 0; step < 20; step += 1) {
            app.terminal.write(sgr(65, 50, 15).repeat(3));
            app.terminal.resize(COLUMNS + (step % 7), ROWS + (step % 5));
            await app.pace(20);
          }
          stallReader(1000);
          const before = app.output.length;
          app.terminal.resize(COLUMNS + 10, ROWS + round);
          await app.wrote((bytes) => bytes.length > before);
          assert.equal(
            ended.event,
            null,
            "the app ended on a slow reader: " + app.output.slice(-600),
          );
        }
        assert.equal((await app.quit()).exitCode, 0);
      },
    );
  }
});
