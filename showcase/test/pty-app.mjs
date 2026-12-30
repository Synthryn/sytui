import process from "node:process";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { createTerminalModel } from "./terminal-model.mjs";
import { createProbeResponder } from "../../packages/sytui/src/testing-kitty-responder.ts";
import { loadGuardedNodePty } from "../../packages/sytui/test/pty/node-pty-test-helper.mjs";

const ROOT = fileURLToPath(new URL("../", import.meta.url));
// Wide enough for the sidebar beside the page: below 90 columns it folds behind Menu.
export const COLUMNS = 100;
export const ROWS = 32;
const nodePty = await loadGuardedNodePty();

/** The start page's heading: on screen once the first frame is drawn. */
export const START_HEADING = "Components for terminal apps";

/** Written once by every terminal session the app starts. */
export const ALT_ON = "\u001b[?1049h";

/** One wait: well past any healthy one on a loaded machine, and well before the runner's limit. */
export const WAIT_MS = 30_000;

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
export const skip = nodePty === null ? "node-pty unavailable" : false;

/** A wait fails after `WAIT_MS` with what was missing, and ends the app, as the test's limit does. */
export function launch(
  signal,
  env = {},
  responder = null,
  size = { columns: COLUMNS, rows: ROWS },
  observer,
) {
  // The caller's colour switches would turn the app monochrome and its multiplexer would keep the
  // app on cells; a test opts into them through `env`.
  const {
    NO_COLOR: _noColor,
    FORCE_COLOR: _forceColor,
    TMUX: _tmux,
    ZELLIJ: _zellij,
    STY: _sty,
    REX_BLOCK: _rexBlock,
    REX_SERVER: _rexServer,
    REX_SESSION: _rexSession,
    ...inherited
  } = process.env;
  const terminal = nodePty.spawn(process.execPath, [join("dist", "main.js")], {
    cols: size.columns,
    rows: size.rows,
    cwd: ROOT,
    env: { ...inherited, TERM: "xterm-256color", ...env },
    name: "xterm-256color",
  });
  const model = createTerminalModel(size.columns, size.rows, observer);
  let output = "";
  // Replaying output into the screen model costs more CPU than reading it. A reader that parses
  // every chunk as it arrives falls behind a busy machine and stalls the app's writes, so chunks
  // wait here until a screen is asked for. An observer needs every chunk in order as it comes.
  let unreplayed = [];
  const replayPending = () => {
    const chunks = unreplayed;
    unreplayed = [];
    for (const chunk of chunks) model.replay(chunk);
  };
  terminal.onData((chunk) => {
    output += chunk;
    if (observer === undefined) unreplayed.push(chunk);
    else model.replay(chunk);
    // A terminal that answers capability probes, which is what selects the Kitty route.
    const reply = responder?.feed(chunk) ?? "";
    if (reply !== "") terminal.write(reply);
  });
  let ended = false;
  const exited = new Promise((resolve) =>
    terminal.onExit((event) => {
      ended = true;
      resolve(event);
    }),
  );
  signal.addEventListener("abort", () => terminal.kill(), { once: true });
  const snapshot = () => {
    replayPending();
    return model.snapshot();
  };
  const screen = () => snapshot().join("\n");
  /** Retries until `check` passes, the app ends or the wait has lasted `WAIT_MS`. */
  const eventually = async (check) => {
    const deadline = performance.now() + WAIT_MS;
    for (;;) {
      // Read before the check: output that arrived with the exit is still checked once.
      const over = ended || signal.aborted;
      const late = performance.now() > deadline;
      try {
        return check();
      } catch (error) {
        // A failed wait must not leave the app holding the test file open.
        if (late) terminal.kill();
        if (over || late) throw error;
      }
      // lint-tests-allow no-real-sleep: the poll interval of every wait here
      await wait(25);
    }
  };
  const until = (text) =>
    eventually(() => {
      if (!screen().includes(text)) throw new Error(`never showed ${text}: ${screen()}`);
    });
  /** `written(output)` is true: a wait on output the screen model cannot read. */
  const wrote = (written) =>
    eventually(() => {
      if (!written(output)) throw new Error(`the awaited output never came: ${output.slice(-400)}`);
    });
  /** Output beyond `since` bytes has stopped for `quietMs`: a wait on what the screen model cannot read (Kitty images). */
  const settled = (since = 0, quietMs = 400) => {
    let length = -1;
    let changed = 0;
    return eventually(() => {
      // An exited app writes nothing more.
      if (ended) return;
      const now = performance.now();
      if (output.length !== length) {
        length = output.length;
        changed = now;
      } else if (length > since && now - changed >= quietMs) return;
      throw new Error(`output never settled: ${output.slice(-400)}`);
    });
  };
  /** `read()` has returned the same value for `quietMs`: for screens with an animation that keeps the output from going quiet. */
  const stable = (read, quietMs = 400) => {
    let value = read();
    let changed = performance.now();
    return eventually(() => {
      const now = performance.now();
      const next = read();
      if (next !== value) {
        value = next;
        changed = now;
      } else if (now - changed >= quietMs) return;
      throw new Error(`value never stabilised: ${screen()}`);
    });
  };
  /** Spaces input: resolves when the app answers with output, or after `maxMs` at the latest. */
  const pace = (maxMs) =>
    new Promise((resolve) => {
      const done = () => {
        clearTimeout(timer);
        answer.dispose();
        resolve();
      };
      const timer = setTimeout(done, maxMs);
      const answer = terminal.onData(done);
    });
  const keys = async (sequence) => {
    for (const key of sequence) {
      terminal.write(key);
      await settled(0, 100);
    }
  };
  /**
   * Opens a page through the search field, on the cell route: types `query` and presses Enter once
   * the list offers `title` as the chosen result, told by its fill.
   */
  const open = async (query, title) => {
    const fills = new Map();
    const styled = createTerminalModel(size.columns, size.rows, {
      onCell: (cell) => fills.set(cell.row * size.columns + cell.column, cell.style.background),
    });
    const fill = (row, column) => fills.get(row * size.columns + column);
    let replayed = 0;
    for (const key of query) terminal.write(key);
    await eventually(() => {
      styled.replay(output.slice(replayed));
      replayed = output.length;
      if (!offered(snapshot(), fill, title))
        throw new Error(`the search never chose ${title}: ${screen()}`);
    });
    terminal.write("\r");
  };
  const clickShown = (text) => {
    const rows = snapshot();
    const row = rows.findIndex((line) => line.includes(text));
    const column = rows[row].indexOf(text) + 1;
    terminal.write(`\u001b[<0;${column + 1};${row + 1}M\u001b[<0;${column + 1};${row + 1}m`);
  };
  const click = async (text) => {
    await until(text);
    clickShown(text);
  };
  /** Wheel the page down a few lines at a time until `text` is on screen, then click it. */
  const scrollAndClick = async (text) => {
    const deadline = performance.now() + WAIT_MS;
    while (!screen().includes(text) && !signal.aborted && performance.now() < deadline) {
      terminal.write("\u001b[<65;60;15M".repeat(4));
      await settled(0, 200);
    }
    await until(text);
    await settled();
    clickShown(text);
  };
  /**
   * Ctrl+C, and the app's end. A session that ends discards unread input, so when the renderer
   * switch was restarting the app the key went with the old session: press it in the new one.
   */
  const quit = async () => {
    const press = () => terminal.write("\u0003");
    let sessions = output.split(ALT_ON).length;
    const watch = terminal.onData(() => {
      const now = output.split(ALT_ON).length;
      if (now > sessions) press();
      sessions = now;
    });
    press();
    await eventually(() => {
      if (!ended) throw new Error(`the app did not end after Ctrl+C: ${output.slice(-400)}`);
    });
    watch.dispose();
    return exited;
  };
  return {
    terminal,
    get output() {
      return output;
    },
    screen,
    eventually,
    until,
    settled,
    wrote,
    pace,
    stable,
    keys,
    open,
    click,
    scrollAndClick,
    quit,
    exited,
  };
}

/**
 * Whether the result list shows `title` chosen: its row is filled unlike the list around it, here
 * the line that counts the results.
 */
function offered(lines, fill, title) {
  const count = lines.findIndex((line) => line.includes("Enter opens"));
  if (count < 0) return false;
  const counted = /\d+ found/u.exec(lines[count])?.index ?? -1;
  // A result starts a cell before the count, which is padded one cell wider.
  const start = new RegExp(`[ ▐]${title}(?= {2}|▌)`, "u");
  return lines.slice(0, count).some((line, row) => {
    const column = counted - 1;
    return (
      start.exec(line.slice(column - 1))?.index === 0 && fill(row, column) !== fill(count, column)
    );
  });
}

export const kittyTerminal = () =>
  createProbeResponder({ cols: COLUMNS, rows: ROWS, cellPixelWidth: 9, cellPixelHeight: 19 });
export const KITTY_ENV = { TERM: "xterm-kitty", COLORTERM: "truecolor" };

// A transmit or display command: the graphics route drew an image, not just asked about one.
export const drewImage = (output) =>
  output
    .split("\u001b_G")
    .slice(1)
    .some((command) => {
      const ends = [command.indexOf(";"), command.indexOf("\u001b")].filter((end) => end >= 0);
      const control = command.slice(0, ends.length === 0 ? command.length : Math.min(...ends));
      return control.split(",").some((pair) => ["a=t", "a=T", "a=p"].includes(pair));
    });
