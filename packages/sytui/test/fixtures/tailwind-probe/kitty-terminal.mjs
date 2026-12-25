// PTY peer of the Kitty-route probe. It spawns the scene server (kitty-child.ts) in a real
// pseudo-terminal, answers its startup probes like a Kitty terminal so the application selects the
// pixel route, and reads back what that terminal would show: the cell grid with its attributes and
// the placed images with their pixels.
import { createHash } from "node:crypto";
import { createServer } from "node:net";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { createProbeResponder } from "../../../../../scripts/bench/pty-latency/probes.mjs";
import { decodeRgbaUploads, replayGraphics } from "../../support/kitty-model.mjs";
import { supportsCanonicalNodeVersion } from "../../../../../scripts/release/release-package-contract.mjs";
import {
  createOwnedDirectory,
  removeOwnedDirectory,
} from "../../../../../scripts/release/owned-temporary-directory.mjs";
import { loadNodePty, ptySupport } from "../../pty/node-pty-test-helper.mjs";

const ROOT = fileURLToPath(new URL("../../../../../", import.meta.url));
const CHILD = fileURLToPath(new URL("./kitty-child.ts", import.meta.url));
// The fixture root is 640x384 px: 80x24 cells of 8x16 px.
const CELL = Object.freeze({ cellPixelWidth: 8, cellPixelHeight: 16 });
const SENTINEL = "\u001b[24~";
const ESCAPE_GAP_MS = 250;
const POLL_MS = 10;
/** The scene server's failure when its application gave up on the terminal's graphics replies. */
export const GRAPHICS_UNPROVEN = "the graphics replies were not proven";
// Every frame ends with the synchronized-output end marker; bytes after the last one are a frame
// still being written.
const FRAME_END = "\u001b[?2026l";
const ESC = "\u001b";
const MARKER = new RegExp(`${ESC}\\]9;sytui-probe:\\d+:([A-Za-z0-9+/=]*)\\u0007`, "gu");
// One token per control sequence, line control or printable character.
const TOKEN = new RegExp(
  `${ESC}\\[([<-?]?)([0-9;:]*)([ -/]*)([@-~])|${ESC}[\\]_P^][^\\u0007${ESC}]*(?:\\u0007|${ESC}\\\\)|${ESC}([78])|${ESC}[=>]|([\\r\\n])|([^\\u0000-\\u001f\\u007f])`,
  "gu",
);

const CURSOR_COLOR = new RegExp(`${ESC}\\](?:12;#[0-9a-f]{6}|112)`, "gu");

const ATTRIBUTES = new Map([
  [1, { bold: true }],
  [2, { dim: true }],
  [3, { italic: true }],
  [5, { blink: true }],
  [7, { inverse: true }],
  [8, { conceal: true }],
  [9, { strike: true }],
  [21, { underline: "2" }],
  [22, { bold: false, dim: false }],
  [23, { italic: false }],
  [24, { underline: false }],
  [25, { blink: false }],
  [27, { inverse: false }],
  [28, { conceal: false }],
  [29, { strike: false }],
  [39, { fg: false }],
  [49, { bg: false }],
  [53, { overline: true }],
  [55, { overline: false }],
  [59, { ul: false }],
]);
const COLOR_SLOTS = new Map([
  [38, "fg"],
  [48, "bg"],
  [58, "ul"],
]);
// What a blank or concealed cell still shows: its glyph attributes paint nothing.
const BLANK_FIELDS = ["bg", "underline", "ul", "strike", "inverse", "overline", "conceal"];
const GLYPH_FIELDS = [...BLANK_FIELDS, "fg", "bold", "dim", "italic", "blink"];

/** The attributes `params` leave on `style`; codes outside the table are reported as unmodelled. */
function applySgr(style, params, unmodelled) {
  const values = params === "" ? ["0"] : params.split(";");
  let next = style;
  for (let at = 0; at < values.length; at += 1) {
    const [head, ...sub] = values[at].split(":");
    const code = Number(head);
    const slot = COLOR_SLOTS.get(code);
    if (code === 0) next = {};
    else if (slot !== undefined) {
      // `38;2;r;g;b` and `38;5;n` spend the following parameters; `38:2::r:g:b` carries its own.
      const spent = sub.length > 0 ? 0 : values[at + 1] === "2" ? 4 : 2;
      next = {
        ...next,
        [slot]: [...sub, ...values.slice(at + 1, at + 1 + spent)].join(":"),
      };
      at += spent;
    } else if (code === 4) next = { ...next, underline: sub[0] === "0" ? false : (sub[0] ?? "1") };
    else if ((code >= 30 && code <= 37) || (code >= 90 && code <= 97)) next = { ...next, fg: head };
    else if ((code >= 40 && code <= 47) || (code >= 100 && code <= 107))
      next = { ...next, bg: head };
    else if (ATTRIBUTES.has(code)) next = { ...next, ...ATTRIBUTES.get(code) };
    else unmodelled.add(`SGR ${head}`);
  }
  return next;
}

/** @returns {[string, Record<string, unknown>][][]} one `[character, attributes]` per cell */
const blankGrid = (columns, rows) =>
  Array.from({ length: rows }, () => Array.from({ length: columns }, () => [" ", {}]));

/**
 * The cell grid a terminal of `size` shows after `text`: one string of characters per row and,
 * per row, the visible attributes of every cell.
 * shortcut: every character is one cell wide (the probe scenes are ASCII plus box drawing);
 * measure widths when a scene needs wide characters.
 */
export function replayCells(text, { columns, rows }) {
  let grid = blankGrid(columns, rows);
  let row = 0;
  let column = 0;
  let style = {};
  let saved = { row, column, style };
  const unmodelled = new Set();
  for (const match of text.matchAll(TOKEN)) {
    const [sequence, prefix, params, intermediate, final, cursor, line, printable] = match;
    if (printable !== undefined) {
      if (column >= columns) {
        column = 0;
        row = Math.min(rows - 1, row + 1);
      }
      grid[row][column] = [printable, style];
      column += 1;
    } else if (line !== undefined) {
      if (line === "\r") column = 0;
      else row = Math.min(rows - 1, row + 1);
    } else if (cursor !== undefined) {
      if (cursor === "7") saved = { row, column, style };
      else ({ row, column, style } = saved);
    } else if (final === undefined) {
      // String controls (OSC, APC, DCS) and keypad modes do not touch the grid.
    } else if (prefix !== "" || intermediate !== "") {
      if (prefix === "?" && params === "1049" && "hl".includes(final))
        grid = blankGrid(columns, rows);
    } else if (final === "H" || final === "f") {
      const [line1 = "", column1 = ""] = params.split(";");
      row = Math.min(rows - 1, Math.max(0, Number(line1 || 1) - 1));
      column = Math.min(columns - 1, Math.max(0, Number(column1 || 1) - 1));
    } else if (final === "m") style = applySgr(style, params, unmodelled);
    else if (final === "J" && (params === "2" || params === "3")) grid = blankGrid(columns, rows);
    else if (final === "J" && (params === "" || params === "0")) {
      for (let index = column; index < columns; index += 1) grid[row][index] = [" ", {}];
      grid.splice(row + 1, rows, ...blankGrid(columns, rows - row - 1));
    } else if (final === "C") column = Math.min(columns - 1, column + Number(params || 1));
    // Reports and window queries the peer answers; they do not touch the grid.
    else if (!"cntu".includes(final)) unmodelled.add(`CSI ${sequence.slice(2)}`);
  }
  return {
    rows: grid.map((cells) => cells.map(([character]) => character).join("")),
    styles: grid.map((cells) => runs(cells.map(visibleStyle))),
    unmodelled: [...unmodelled],
  };
}

function visibleStyle([character, style]) {
  const fields = character === " " || style.conceal === true ? BLANK_FIELDS : GLYPH_FIELDS;
  return fields
    .filter((field) => style[field] !== undefined && style[field] !== false)
    .map((field) => `${field}=${String(style[field])}`)
    .join(",");
}

/** Run-length form of a row: `[count, value]` per run. */
function runs(values) {
  const found = [];
  for (const value of values) {
    const last = found.at(-1);
    if (last !== undefined && last[1] === value) last[0] += 1;
    else found.push([1, value]);
  }
  return found;
}

function placedImages(text) {
  const replay = replayGraphics(text);
  const problems = [...replay.violations, ...replay.unmodelled];
  if (problems.length > 0) throw new Error(`Kitty graphics model: ${problems.join("; ")}`);
  const uploads = decodeRgbaUploads(text);
  return replay.livePlacements
    .map(({ id, row, col, c, r, z }) => {
      const image = uploads.get(id);
      if (image === undefined) throw new Error(`Kitty graphics model: image ${id} is not RGBA`);
      const pixels = createHash("sha256").update(image.rgba).digest("hex").slice(0, 16);
      return {
        row,
        col,
        c,
        r,
        z,
        width: image.width,
        height: image.height,
        pixels,
      };
    })
    .toSorted((left, right) => left.row - right.row || left.col - right.col || left.z - right.z);
}

function evidenceOf(text, size) {
  const cells = replayCells(text, size);
  if (cells.unmodelled.length > 0)
    throw new Error(`cell model: unmodelled ${cells.unmodelled.join(", ")}`);
  const images = placedImages(text);
  // OSC 12 sets the cursor colour and OSC 112 resets it: the last one is the colour the caret has.
  const caret = text.match(CURSOR_COLOR)?.at(-1) ?? null;
  const visible = cells.rows.map((line) => line.trimEnd());
  return {
    shape: JSON.stringify([size.columns, cells.rows, cells.styles, images, caret]),
    summary: {
      text: visible.join("\n").trimEnd(),
      styleGroups: new Set(cells.styles.flat().map(([, style]) => style)).size,
      images,
    },
  };
}

export async function kittyTerminalSkip() {
  return (await ptySupport(supportsCanonicalNodeVersion(process.versions.node))).skip;
}

/**
 * Spawn the scene server in a PTY that answers like a Kitty terminal.
 * @param {{ env?: Record<string, string> }} [options]
 */
export async function openKittyTerminal({ env = {} } = {}) {
  const nodePty = await loadNodePty();
  if (nodePty === null) throw new Error("node-pty is unavailable");
  const directory = createOwnedDirectory("sytui-tailwind-probe-");
  const socketPath = join(directory, "control.sock");
  const server = createServer();
  const connected = Promise.withResolvers();
  server.once("connection", connected.resolve);
  server.listen(socketPath);
  let size = { columns: 80, rows: 24 };
  // NO_COLOR selects the cell route: the probe must not inherit it from the invoking shell.
  // A multiplexer marker inherited from the developer's terminal keeps the app on cells.
  const {
    NO_COLOR: _noColor,
    TMUX: _tmux,
    ZELLIJ: _zellij,
    STY: _sty,
    MOSH_CONNECTION: _moshConnection,
    MOSH_IP: _moshIp,
    MOSH_PORT: _moshPort,
    REX_BLOCK: _rexBlock,
    REX_SERVER: _rexServer,
    REX_SESSION: _rexSession,
    ...inherited
  } = process.env;
  const terminal = nodePty.spawn(process.execPath, ["--import", "tsx", CHILD], {
    cols: size.columns,
    rows: size.rows,
    cwd: ROOT,
    name: "xterm-kitty",
    env: {
      ...inherited,
      ...env,
      TERM: "xterm-kitty",
      COLORTERM: "truecolor",
      SYTUI_TEST_PROBE_SOCKET: socketPath,
    },
  });
  const newResponder = () => createProbeResponder({ cols: size.columns, rows: size.rows, ...CELL });
  let responder = newResponder();
  // Output since the last mount, and where the last acknowledged command ended in it.
  let segment = "";
  let acknowledged = 0;
  let scanned = 0;
  let sentinels = 0;
  let exited = false;
  let waiting = null;
  const fail = (reason) => {
    waiting?.reject(new Error(`${reason}; output tail: ${JSON.stringify(segment.slice(-400))}`));
    waiting = null;
  };
  terminal.onData((data) => {
    segment += data;
    const reply = responder.feed(data);
    if (reply !== "") terminal.write(reply);
    MARKER.lastIndex = scanned;
    const marker = MARKER.exec(segment);
    if (marker === null) return;
    scanned = marker.index + marker[0].length;
    acknowledged = marker.index;
    const failure = Buffer.from(marker[1], "base64").toString();
    if (failure === "") waiting?.resolve();
    else fail(`the scene server failed: ${failure}`);
    waiting = null;
  });
  terminal.onExit(() => {
    exited = true;
    connected.reject(new Error(`the scene server exited: ${segment.slice(-400)}`));
    fail("the scene server exited");
  });
  const socket = await connected.promise.catch((error) => {
    terminal.kill();
    server.close();
    removeOwnedDirectory(directory);
    throw error;
  });
  // No private deadline: a dead server rejects through onExit, a silent one ends with the test.
  const command = async (fields) => {
    if (exited) throw new Error("the scene server exited");
    const { promise, resolve, reject } = Promise.withResolvers();
    waiting = { resolve, reject };
    socket.write(`${JSON.stringify(fields)}\n`);
    await promise;
  };
  return {
    async mount(scene) {
      const { row, classes, on, environment, columns, rows, motion = false } = scene;
      segment = "";
      scanned = 0;
      acknowledged = 0;
      // No application runs between scenes, so the size changes before anything reads it.
      if (columns !== size.columns || rows !== size.rows) {
        size = { columns, rows };
        terminal.resize(columns, rows);
      }
      responder = newResponder();
      try {
        await command({ op: "mount", row, classes, on, environment, motion });
      } catch (error) {
        if (!String(error).includes(GRAPHICS_UNPROVEN)) throw error;
        // A stalled machine answered later than the application waits, which leaves any terminal on
        // cells. The scene is not measured there: start it on an application that has the proof.
        await this.mount(scene);
      }
    },
    show: ({ row, classes, on }) => command({ op: "show", row, classes, on }),
    async input(bytes) {
      terminal.write(bytes);
      // A trailing ESC is a key of its own only once its ambiguity window (50 ms) has passed.
      if (bytes.endsWith(ESC)) await delay(ESCAPE_GAP_MS);
      await command({ op: "routed" });
      terminal.write(SENTINEL);
      sentinels += 1;
      await command({ op: "input", sentinels });
    },
    unmount: () => command({ op: "unmount" }),
    evidence: () => evidenceOf(segment.slice(0, acknowledged), size),
    live() {
      const end = segment.lastIndexOf(FRAME_END);
      return evidenceOf(end < 0 ? "" : segment.slice(0, end + FRAME_END.length), size);
    },
    mark: () => segment.length,
    framesSince: (mark) => segment.slice(mark).split(FRAME_END).length - 1,
    async until(done, what, deadlineMs = Number.POSITIVE_INFINITY) {
      const start = performance.now();
      let seen = -1;
      for (;;) {
        if (exited) throw new Error(`the scene server exited while waiting for ${what}`);
        // Replaying is linear in the output: only look again when something was written.
        if (segment.length !== seen) {
          seen = segment.length;
          if (done(this.live())) return performance.now() - start;
        }
        if (performance.now() - start > deadlineMs)
          throw new Error(`${what} did not happen within ${deadlineMs} ms`);
        await delay(POLL_MS);
      }
    },
    async close() {
      socket.destroy();
      if (!exited) terminal.kill();
      await new Promise((resolve) => server.close(resolve));
      removeOwnedDirectory(directory);
    },
  };
}
