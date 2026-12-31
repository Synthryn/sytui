import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import process from "node:process";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import test, { afterEach } from "node:test";
import { fileURLToPath } from "node:url";
import { inflateSync } from "node:zlib";

import { ptySupport } from "./pty/node-pty-test-helper.mjs";
import { supportsCanonicalNodeVersion } from "../../../scripts/release/release-package-contract.mjs";
import {
  createOwnedDirectory,
  removeOwnedDirectory,
} from "../../../scripts/release/owned-temporary-directory.mjs";

const COLUMNS = 40;
const ROWS = 14;
const CELL = Object.freeze({ width: 10, height: 20 });
// Later probes follow the first frame, so a "no graphics" verdict waits for output to stop.
const QUIET_MS = 500;
const CHILD = fileURLToPath(new URL("./kitty-graphics-pty-child.mjs", import.meta.url));
const MEDIA_CHILD = fileURLToPath(new URL("./kitty-graphics-media-child.mjs", import.meta.url));
const DIRECT_CHILD = fileURLToPath(new URL("./kitty-graphics-direct-child.mjs", import.meta.url));
const CHARTS_CHILD = fileURLToPath(new URL("./kitty-graphics-charts-child.mjs", import.meta.url));
const PHASES_CHILD = fileURLToPath(new URL("./kitty-graphics-phases-child.mjs", import.meta.url));
const PHASE_PREFIX = "\u001b]9;sytui-phase:";

const { nodePty, skip } = await ptySupport(supportsCanonicalNodeVersion(process.versions.node));
const testOptions = Object.freeze({
  skip,
});
// A test that hits its limit leaves its child running; nothing else would end it.
const live = new Set();
afterEach(() => {
  for (const terminal of live) terminal.kill();
  live.clear();
});

test(
  "a Kitty terminal receives zlib uploads and placements for rich paint",
  testOptions,
  async () => {
    const run = await runAgainstKitty({}, { shows: hasPlacement });
    const frameImages = frameUploads(run);
    assert.ok(frameImages.length > 0, `no frame image was uploaded: ${run.summary()}`);
    for (const image of frameImages) {
      assert.equal(image.compression, "z", "frame uploads are zlib compressed");
      assert.equal(image.rgba.length, image.width * image.height * 4, "upload decodes to RGBA");
    }
    const placed = run.placements.filter((placement) =>
      frameImages.some((image) => image.id === placement.id),
    );
    assert.ok(placed.length > 0, `no frame image was placed: ${run.summary()}`);
    for (const placement of placed) {
      // Placements sit below text and never move the cursor.
      assert.ok(placement.z < 0, `placement z=${placement.z} is below text`);
      assert.equal(placement.cursorMovement, "1");
    }
  },
);

test(
  "an unchanged frame uploads nothing; a move re-places resident surfaces without uploading; one changed surface uploads once",
  testOptions,
  async () => {
    const run = await runAgainstKitty({}, { child: PHASES_CHILD, until: "end" });
    const phase = (name) => phaseOf(run, name);
    assert.ok(frameUploads(phase("start")).length > 0, run.summary());
    assert.equal(
      frameUploads(phase("unchanged")).length,
      0,
      `an unchanged repaint uploads nothing: ${run.summary()}`,
    );
    assert.equal(phase("unchanged").placements.length, 0, "an unchanged repaint re-places nothing");
    // The move is a diff against the presented frame, not a screen erase, so the
    // terminal keeps every image: surfaces are placed again, never uploaded again.
    // The peer answers a placement of a freed image with ENOENT and records none,
    // so each recorded placement proves its image was still resident.
    assert.equal(
      frameUploads(phase("moved")).length,
      0,
      "a move keeps the resident images and uploads nothing",
    );
    const resident = new Set(frameUploads(phase("start")).map((image) => image.id));
    assert.ok(phase("moved").placements.length > 0, "moved surfaces are placed again");
    for (const placement of phase("moved").placements) {
      assert.ok(resident.has(placement.id), `placement ${placement.id} reuses a resident image`);
    }
    // A changed surface is sent once, as an in-place edit or an upload; nothing else re-uploads.
    const changed = phase("changed");
    assert.equal(
      frameUploads(changed).length + changed.edits,
      1,
      `the changed surface is sent exactly once: ${run.summary()}`,
    );
  },
);

test(
  "an unanswered cursor challenge only delays graphics until its deadline",
  testOptions,
  async () => {
    const run = await runAgainstKitty({}, { answerCursor: false, shows: hasUpload });
    assert.ok(frameUploads(run).length > 0, `graphics never started: ${run.summary()}`);
  },
);

test(
  "separately read startup replies prove graphics after a first cell frame, which repaints once",
  testOptions,
  async () => {
    const run = await runAgainstKitty({}, { splitReplies: true, shows: hasUpload });
    assert.ok(frameUploads(run).length > 0, run.summary());
    const frames = run.output.split("kitty-qualification").length - 1;
    assert.ok(frames >= 1 && frames <= 2, `first frame, then at most one repaint: ${frames}`);
  },
);

test(
  "a size answer after its deadline upgrades a still page, which is sent once",
  testOptions,
  async () => {
    const run = await runAgainstKitty(
      {},
      { sizesAfterMs: 5500, shows: hasPlacement, untilQuiet: true },
    );
    const sent = frameUploads(run).map(
      ({ width, height, rgba }) =>
        `${width}x${height} ${createHash("sha256").update(rgba).digest("hex")}`,
    );
    assert.ok(sent.length > 0, run.summary());
    assert.equal(new Set(sent).size, sent.length, `an image was sent twice: ${run.summary()}`);
  },
);

for (const { name, disturb } of [
  { name: "Ctrl+L", disturb: (terminal) => terminal.write("\u000c") },
  {
    name: "a resize signal at the same size",
    // The terminal's own pid is the PTY guardian's, so the child names itself.
    disturb: (_terminal, output) =>
      process.kill(Number(/sytui-pid:(\d+)/u.exec(output)?.[1]), "SIGWINCH"),
  },
]) {
  test(`${name} sets the modes again and sends every image again`, testOptions, async () => {
    const run = await runAgainstKitty(
      {},
      { child: DIRECT_CHILD, shows: hasAllMedia, disturb, showsAfter: hasAllMedia },
    );
    const after = phaseOf(run, "disturbed");
    assert.ok(frameUploads(after).length > 0, run.summary());
    const output = run.output.slice(run.disturbedAt);
    for (const mode of ["?1049h", "?1003h", "?1006h", "?2004h"]) {
      assert.ok(output.includes(`${ESCAPE}[${mode}`), `${mode} is set again: ${run.summary()}`);
    }
    assert.ok(!output.includes(`${ESCAPE}[?1049l`), "the screen is never left");
  });
}

test("SYTUI_RENDERER=cell renders cells without probing graphics", testOptions, async () => {
  const run = await runAgainstKitty({ SYTUI_RENDERER: "cell" });
  assert.equal(run.graphicsCommands, 0, run.summary());
});

for (const options of [
  { colorDepth: "monochrome" },
  { styleEnvironment: { colorDepth: "monochrome" } },
  { styleEnvironment: { noColor: true } },
]) {
  test(`run(${JSON.stringify(options)}) renders cells, as NO_COLOR does`, testOptions, async () => {
    const run = await runAgainstKitty(
      { SYTUI_TEST_RUN_OPTIONS: JSON.stringify(options) },
      { untilQuiet: true },
    );
    assert.equal(run.graphicsCommands, 0, run.summary());
  });
}

test("a multiplexer route renders cells without probing graphics", testOptions, async () => {
  const run = await runAgainstKitty({ TMUX: "/tmp/tmux-qualification,1,0" });
  assert.equal(run.graphicsCommands, 0, run.summary());
});

test(
  "Image, Canvas and Icon upload as Kitty APC graphics with clean escapes",
  testOptions,
  async () => {
    const run = await runAgainstKitty(
      {},
      {
        child: MEDIA_CHILD,
        shows: (seen) => hasPlacement(seen) && allColours(seen, isRed, isBlue, isGreen),
      },
    );
    const surfaces = frameUploads(run);
    assert.ok(surfaces.length > 0, `no media surface was uploaded: ${run.summary()}`);
    assert.ok(run.output.includes("\u001b_G"), "the media scene emits Kitty APC sequences");
    assert.ok(
      run.placements.some((placement) => surfaces.some((image) => image.id === placement.id)),
      `no media surface was placed: ${run.summary()}`,
    );
    assert.ok(hasPixel(surfaces, isRed), "image red pixels");
    assert.ok(hasPixel(surfaces, isBlue), "image blue pixels");
    assert.ok(hasPixel(surfaces, isGreen), "canvas green pixels");
    // Everything left after removing complete APC/CSI/OSC/save-restore sequences
    // must be printable: a stray ESC or APC body would be garbage on screen.
    assert.ok(!visibleText(run.output).includes(ESCAPE), "no stray ESC outside complete sequences");
    assert.ok(!/(^|[^\w])a=[pTtd],/u.test(visibleText(run.output)), "no APC body leaked as text");
  },
);

test(
  "the media scene renders author fallbacks without graphics on the cell route",
  testOptions,
  async () => {
    const run = await runAgainstKitty({ SYTUI_RENDERER: "cell" }, { child: MEDIA_CHILD });
    assert.equal(run.graphicsCommands, 0, run.summary());
    const text = visibleText(run.output);
    for (const fallback of ["FALLIMG", "FALLCANVAS", "OK"]) {
      assert.ok(text.includes(fallback), `${fallback} is drawn: ${run.summary()}`);
    }
    assert.ok(!text.includes("ALT"), "author fallback replaces alt text");
    assert.ok(!text.includes(ESCAPE), "no stray ESC outside complete sequences");
  },
);

test(
  "the direct run() path uploads Image, Canvas and Chart as Kitty graphics",
  testOptions,
  async () => {
    const run = await runAgainstKitty(
      {},
      {
        child: DIRECT_CHILD,
        shows: (seen) =>
          hasPlacement(seen) && allColours(seen, isRed, isBlue, isGreen, isFirstSeries),
      },
    );
    const surfaces = frameUploads(run);
    assert.ok(surfaces.length > 0, `no media surface was uploaded: ${run.summary()}`);
    assert.ok(
      run.placements.some((placement) => surfaces.some((image) => image.id === placement.id)),
      `no media surface was placed: ${run.summary()}`,
    );
    assert.ok(hasPixel(surfaces, isRed), "image red pixels");
    assert.ok(hasPixel(surfaces, isBlue), "image blue pixels");
    assert.ok(hasPixel(surfaces, isGreen), "canvas green pixels");
    assert.ok(hasPixel(surfaces, isFirstSeries), "chart bar pixels");
    assert.ok(!visibleText(run.output).includes(ESCAPE), "no stray ESC outside complete sequences");
  },
);

test(
  "the direct run() path draws Image, Canvas and Chart author fallbacks on the cell route",
  testOptions,
  async () => {
    const run = await runAgainstKitty({ SYTUI_RENDERER: "cell" }, { child: DIRECT_CHILD });
    assert.equal(run.graphicsCommands, 0, run.summary());
    const text = visibleText(run.output);
    for (const fallback of ["FALLIMG", "FALLCANVAS", "FALLCHART"]) {
      assert.ok(text.includes(fallback), `${fallback} is drawn: ${run.summary()}`);
    }
    assert.ok(!text.includes("ALT"), "author fallback replaces alt text");
    assert.ok(!text.includes(ESCAPE), "no stray ESC outside complete sequences");
  },
);

test("Chart and Sparkline upload vector layers as Kitty graphics", testOptions, async () => {
  const run = await runAgainstKitty(
    {},
    { child: CHARTS_CHILD, shows: (seen) => allColours(seen, isFirstSeries, isSecondSeries) },
  );
  const surfaces = frameUploads(run);
  assert.ok(surfaces.length > 0, `no chart surface was uploaded: ${run.summary()}`);
  assert.ok(hasPixel(surfaces, isFirstSeries), "chart bar pixels");
  assert.ok(hasPixel(surfaces, isSecondSeries), "sparkline line pixels");
  assert.ok(!visibleText(run.output).includes(ESCAPE), "no stray ESC outside complete sequences");
});

test("Chart and Sparkline keep their cell plots on the cell route", testOptions, async () => {
  const run = await runAgainstKitty({ SYTUI_RENDERER: "cell" }, { child: CHARTS_CHILD });
  assert.equal(run.graphicsCommands, 0, run.summary());
  const text = visibleText(run.output);
  assert.ok(text.includes("FALLCHART"), `chart fallback is drawn: ${run.summary()}`);
  assert.match(text, /[▁▂▃▄▅▆▇█]{4}/u, "sparkline block plot is drawn");
});

/**
 * Run the child in a PTY whose peer answers like a Kitty terminal: window and
 * cell pixel geometry, primary device attributes, mode reports, and graphics
 * transfers, placements and deletes.
 */
async function runAgainstKitty(
  environment,
  {
    child = CHILD,
    until = "ready",
    answerCursor = true,
    shows = () => true,
    splitReplies = false,
    sizesAfterMs = 0,
    untilQuiet = false,
    disturb = null,
    showsAfter = () => true,
  } = {},
) {
  assert.ok(nodePty, "node-pty is required");
  // NO_COLOR, a multiplexer or a forced renderer select the cell route; the qualification must not
  // inherit them from the invoking shell.
  const {
    NO_COLOR: _noColor,
    TMUX: _tmux,
    ZELLIJ: _zellij,
    STY: _sty,
    REX_BLOCK: _rexBlock,
    REX_SERVER: _rexServer,
    REX_SESSION: _rexSession,
    SSH_CONNECTION: _ssh,
    SYTUI_RENDERER: _renderer,
    ...inherited
  } = process.env;
  const directory = createOwnedDirectory("sytui-kitty-phases-");
  const gate = join(directory, "painted");
  const terminal = nodePty.spawn(process.execPath, [child], {
    cols: COLUMNS,
    rows: ROWS,
    cwd: fileURLToPath(new URL("../../..", import.meta.url)),
    env: {
      ...inherited,
      ...environment,
      COLORTERM: "truecolor",
      TERM: "xterm-kitty",
      SYTUI_TEST_PHASE_GATE: gate,
    },
    name: "xterm-kitty",
  });
  live.add(terminal);
  // Graphics observed since each phase marker; "start" precedes the first.
  let current = { uploads: [], placements: [], edits: 0 };
  const run = {
    graphicsCommands: 0,
    uploads: [],
    placements: [],
    phases: new Map([["start", current]]),
    output: "",
    disturbedAt: null,
    summary() {
      return JSON.stringify({
        graphicsCommands: this.graphicsCommands,
        uploads: this.uploads.map(({ id, width, height }) => ({
          id,
          width,
          height,
        })),
        placements: this.placements,
        tail: this.output.slice(-600),
      });
    },
  };
  const images = new Map();
  let pending = null;
  let buffer = "";
  const cellRoute =
    environment.SYTUI_RENDERER === "cell" ||
    environment.TMUX !== undefined ||
    environment.SYTUI_TEST_RUN_OPTIONS !== undefined;
  let quietTimer;

  let replyTail = Promise.resolve();
  const reply = (text) => {
    if (!splitReplies) {
      terminal.write(text);
      return;
    }
    replyTail = replyTail.then(
      () =>
        new Promise((resolve) =>
          setTimeout(() => {
            terminal.write(text);
            resolve();
          }, 20),
        ),
    );
  };
  const graphics = (body) => {
    run.graphicsCommands += 1;
    const separator = body.indexOf(";");
    const control = separator < 0 ? body : body.slice(0, separator);
    const payload = separator < 0 ? "" : body.slice(separator + 1);
    const keys = Object.fromEntries(
      control
        .split(",")
        .filter((field) => field.includes("="))
        .map((field) => field.split("=", 2)),
    );
    const action = keys.a ?? "t";
    const quiet = Number(keys.q ?? "0");
    if (action === "q") {
      // Uploads are only read in band. Accepting a file medium would switch them to raw files.
      const inBand = (keys.t ?? "d") === "d";
      reply(`\u001b_Gi=${keys.i};${inBand ? "OK" : "EINVAL:unsupported medium"}\u001b\\`);
      return;
    }
    if (action === "t" || action === "T") {
      if (keys.i !== undefined) pending = { keys, chunks: [] };
      if (pending === null) return;
      pending.chunks.push(payload);
      if (keys.m === "1") return;
      const { keys: first, chunks } = pending;
      pending = null;
      let data = Buffer.from(chunks.join(""), "base64");
      if (first.o === "z") data = inflateSync(data);
      const upload = {
        id: first.i,
        width: Number(first.s ?? 0),
        height: Number(first.v ?? 0),
        compression: first.o ?? "",
        rgba: data,
      };
      images.set(first.i, upload);
      run.uploads.push(upload);
      current.uploads.push(upload);
      if (first.a === "T") {
        run.placements.push(placementOf(first));
        current.placements.push(placementOf(first));
      }
      if (Number(first.q ?? "0") < 1) reply(`\u001b_G${identity(first)};OK\u001b\\`);
      return;
    }
    if (action === "f") {
      // An in-place edit answers under its frame number; it is not an upload.
      current.edits += 1;
      if (quiet < 1) {
        const verdict = images.has(keys.i) ? "OK" : "ENOENT:no such image";
        reply(`\u001b_G${identity(keys)},r=1;${verdict}\u001b\\`);
      }
      return;
    }
    if (action === "p") {
      if (!images.has(keys.i)) {
        if (quiet < 2) reply(`\u001b_G${identity(keys)};ENOENT:no such image\u001b\\`);
        return;
      }
      // A virtual placement keeps the image alive and shows nothing without placeholder cells.
      if (keys.U !== "1") {
        run.placements.push(placementOf(keys));
        current.placements.push(placementOf(keys));
      }
      if (quiet < 1) reply(`\u001b_G${identity(keys)};OK\u001b\\`);
      return;
    }
    if (action === "d" && (keys.d === "I" || keys.d === "A")) images.delete(keys.i);
  };
  const replySize = (text) => {
    if (sizesAfterMs === 0) reply(text);
    else setTimeout(() => live.has(terminal) && terminal.write(text), sizesAfterMs);
  };
  const queries = (text) => {
    for (const name of phaseMarkers(text)) {
      current = { uploads: [], placements: [], edits: 0 };
      run.phases.set(name, current);
    }
    for (const { prefix, params, dollar, final } of csiSequences(text)) {
      if (final === "t" && params === "14") {
        replySize(`\u001b[4;${ROWS * CELL.height};${COLUMNS * CELL.width}t`);
      } else if (final === "t" && params === "16") {
        replySize(`\u001b[6;${CELL.height};${CELL.width}t`);
      } else if (final === "c" && prefix === "" && (params === "" || params === "0")) {
        reply("\u001b[?62;22c");
      } else if (final === "p" && dollar && prefix === "?") {
        reply(`\u001b[?${params};2$y`);
      } else if (final === "u" && prefix === "?") {
        reply("\u001b[?0u");
      }
    }
    trackCursor(text);
  };
  // Kitty tracks the cursor through DECSC, DECRC and CUP, so it answers the
  // native cursor challenge (`CUP`, `CSI 6n`) with the position it was moved to.
  const cursor = { row: 1, column: 1 };
  let savedCursor = { ...cursor };
  const trackCursor = (text) => {
    const pattern = new RegExp(
      String.raw`${ESCAPE}7|${ESCAPE}8|${ESCAPE}\[(\d*);?(\d*)H|${ESCAPE}\[6n`,
      "gu",
    );
    for (let match = pattern.exec(text); match !== null; match = pattern.exec(text)) {
      const [sequence, row, column] = match;
      if (sequence === `${ESCAPE}7`) savedCursor = { ...cursor };
      else if (sequence === `${ESCAPE}8`) Object.assign(cursor, savedCursor);
      else if (sequence === `${ESCAPE}[6n`) {
        if (answerCursor) reply(`${ESCAPE}[${cursor.row};${cursor.column}R`);
      } else Object.assign(cursor, { row: Number(row || "1"), column: Number(column || "1") });
    }
  };

  await new Promise((resolve, reject) => {
    const finish = () => {
      live.delete(terminal);
      terminal.kill();
      removeOwnedDirectory(directory);
      resolve();
    };
    terminal.onData((chunk) => {
      run.output += chunk;
      buffer += chunk;
      for (;;) {
        const start = buffer.indexOf("\u001b_G");
        if (start < 0) {
          // Hold back an escape sequence the PTY split across reads.
          const held = incompleteEscapeStart(buffer);
          queries(buffer.slice(0, held));
          buffer = buffer.slice(held);
          break;
        }
        const end = buffer.indexOf("\u001b\\", start);
        queries(buffer.slice(0, start));
        if (end < 0) {
          buffer = buffer.slice(start);
          break;
        }
        graphics(buffer.slice(start + 3, end));
        buffer = buffer.slice(end + 2);
      }
      // Card and banner: the phases start once both are on screen, not part-way through the repaint.
      if (child === PHASES_CHILD && placedSurfaces(run) >= 2) writeFileSync(gate, "");
      if (!run.phases.has(until) || !shows(run)) return;
      if (disturb !== null && run.disturbedAt === null) {
        current = { uploads: [], placements: [], edits: 0 };
        run.phases.set("disturbed", current);
        run.disturbedAt = run.output.length;
        disturb(terminal, run.output);
        return;
      }
      if (disturb !== null && !showsAfter(current)) return;
      if (!cellRoute && !untilQuiet) return finish();
      clearTimeout(quietTimer);
      quietTimer = setTimeout(finish, QUIET_MS);
    });
    terminal.onExit(() => {
      reject(new Error(`child exited before ${until}: ${run.summary()}`));
    });
  });
  return run;
}

const hasUpload = (run) => frameUploads(run).length > 0;
const placedSurfaces = (run) => {
  const ids = new Set(run.placements.map((placement) => placement.id));
  return frameUploads(run).filter((image) => ids.has(image.id)).length;
};
const hasPlacement = (run) => placedSurfaces(run) > 0;
const allColours = (run, ...colours) =>
  colours.every((matches) => hasPixel(frameUploads(run), matches));
const hasAllMedia = (run) =>
  hasPlacement(run) && allColours(run, isRed, isBlue, isGreen, isFirstSeries);

function phaseOf(run, name) {
  const phase = run.phases.get(name);
  assert.ok(phase, `no ${name} phase: ${run.summary()}`);
  return phase;
}

function* phaseMarkers(text) {
  let index = text.indexOf(PHASE_PREFIX);
  while (index >= 0) {
    const start = index + PHASE_PREFIX.length;
    const end = text.indexOf("\u0007", start);
    if (end < 0) return;
    yield text.slice(start, end);
    index = text.indexOf(PHASE_PREFIX, end);
  }
}

function hasPixel(surfaces, matches) {
  return surfaces.some(({ rgba }) =>
    rgba.some((_, at) => at % 4 === 0 && matches(rgba.subarray(at, at + 4))),
  );
}

const near = (value, target) => Math.abs(value - target) <= 6;
// `--color-chart-1` and `-2` of the dark default theme; bars and lines alike.
const isFirstSeries = ([r, g, b, a]) => a === 255 && near(r, 91) && near(g, 91) && near(b, 240);
const isSecondSeries = ([r, g, b, a]) => a === 255 && near(r, 74) && near(g, 222) && near(b, 128);
const isRed = ([r, g, b, a]) => a === 255 && r > 200 && g < 60 && b < 60;
const isBlue = ([r, g, b, a]) => a === 255 && b > 200 && r < 60 && g < 60;
const isGreen = ([r, g, b, a]) => a === 255 && g > 200 && r < 60 && b < 60;

function frameUploads(run) {
  // The capability probes upload 1x1 images; frame surfaces are larger.
  return run.uploads.filter((upload) => upload.width * upload.height > 1);
}

const ESCAPE = "\u001b";
const APC_PATTERN = new RegExp(String.raw`${ESCAPE}_G[^${ESCAPE}]*${ESCAPE}\\`, "gu");
const CSI_PATTERN = new RegExp(String.raw`${ESCAPE}\[[0-?]*[ -/]*[@-~]`, "gu");
const SAVE_RESTORE_PATTERN = new RegExp(`${ESCAPE}[78=>]`, "gu");
const OSC_PATTERN = new RegExp(`${ESCAPE}\\][^\\u0007${ESCAPE}]*(?:\\u0007|${ESCAPE}\\\\)`, "gu");
// DECRQSS, the two questions a session asks: the attributes set (is 24-bit colour kept) and the
// cursor shape.
const DECRQSS_PATTERN = new RegExp(String.raw`${ESCAPE}P\$q(?:m| q)${ESCAPE}\\`, "gu");

function visibleText(output) {
  return output
    .replaceAll(APC_PATTERN, "")
    .replaceAll(OSC_PATTERN, "")
    .replaceAll(DECRQSS_PATTERN, "")
    .replaceAll(CSI_PATTERN, "")
    .replaceAll(SAVE_RESTORE_PATTERN, "");
}

function* csiSequences(text) {
  let index = text.indexOf(`${ESCAPE}[`);
  while (index >= 0) {
    let cursor = index + 2;
    const prefix = "?>=".includes(text[cursor] ?? "x") ? text[cursor++] : "";
    const paramsStart = cursor;
    while (cursor < text.length && "0123456789;".includes(text[cursor])) cursor += 1;
    const params = text.slice(paramsStart, cursor);
    const dollar = text[cursor] === "$";
    if (dollar) cursor += 1;
    const final = text[cursor] ?? "";
    if (/^[A-Za-z~]$/u.test(final)) yield { prefix, params, dollar, final };
    index = text.indexOf(`${ESCAPE}[`, cursor);
  }
}

function incompleteEscapeStart(text) {
  const escape = text.lastIndexOf(ESCAPE);
  if (escape < 0 || text.length - escape >= 32) return text.length;
  const tail = text.slice(escape);
  if (tail.length === 1) return escape;
  if (tail[1] === "[") {
    const complete = [...csiSequences(tail)].length > 0;
    return complete ? text.length : escape;
  }
  if (tail[1] === "]") {
    const complete = tail.includes("\u0007") || tail.includes(`${ESCAPE}\\`, 1);
    return complete ? text.length : escape;
  }
  return tail[1] === "_" || tail[1] === "P" ? escape : text.length;
}

/** Kitty echoes the image and placement ids it was given. */
function identity(keys) {
  return keys.p === undefined ? `i=${keys.i}` : `i=${keys.i},p=${keys.p}`;
}

function placementOf(keys) {
  return {
    id: keys.i,
    z: Number(keys.z ?? "0"),
    cursorMovement: keys.C ?? "0",
  };
}
