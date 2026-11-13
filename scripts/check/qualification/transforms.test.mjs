// D-32 on the Kitty route: `translate-*`, `scale-*`, `hover:scale-105` and `active:scale-95`
// move and scale the card, measured as the pixel box of the card's own colour on the composed
// screen (red cell backgrounds plus the red pixels of the placements on screen). A transform
// transition (D-36) is measured the same way, frame by frame, between its rest and end boxes.
// The cell route keeps the layout box: its screen is identical with and without the class.
//
// `animate-spin` is measured from the screen captures of a real run: the spin keyframes rotate the
// glyph of the text node, and the Kitty route must keep redrawing it (successive captures differ).
//
// Requires `npm run build` (the sytui dist the fixture imports) and the native host build.
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  afterDrawn,
  appNode,
  CELLS_PAINTED,
  CONTENT_UPLOAD,
  ptyUnavailableReason,
  REPOSITORY_ROOT,
  runInPty,
  SETTLED_QUIET_SECONDS,
} from "./harness.mjs";
import { decodeRgbaUploads, parseGraphicsStream } from "./kitty-model.mjs";
import { renderCells, renderStyledCells } from "./screen-model.mjs";

const FIXTURE = `${REPOSITORY_ROOT}/scripts/check/qualification/fixtures/transform-app.mjs`;
const skip = ptyUnavailableReason() ?? false;
const VIEWPORT = { columns: 40, rows: 12 };
// pty-run answers the cell-size queries with these pixels.
const CELL = { width: 10, height: 22 };
// A logical pixel is a sixteenth of a cell height (`LengthScale`), on both axes.
const DEVICE_PER_LOGICAL = CELL.height / 16;
// A cell inside the card: at rest it covers columns 17..27 and rows 3..6 (160..270 by 44..132 px).
const OVER_CARD = { column: 22, row: 5 };
const ESC = "\u001b";
const mouse = (code, { column, row }) => `${ESC}[<${code};${column};${row}M`;
const HOVER = mouse(35, OVER_CARD);
const PRESS = mouse(0, OVER_CARD);
const QUIT = "\u0003";

const runs = new Map();
/** One run of the fixture with `classes`; `act` is what the pointer does once it is drawn. */
function card(classes, { act, cell = false } = {}) {
  const key = `${classes}|${act ?? ""}|${cell}`;
  if (!runs.has(key)) {
    const ready = cell ? CELLS_PAINTED : CONTENT_UPLOAD;
    runs.set(
      key,
      runInPty([appNode() ?? "node", FIXTURE], {
        cols: VIEWPORT.columns,
        rows: VIEWPORT.rows,
        term: cell ? "xterm-256color" : "xterm-kitty",
        env: {
          SYTUI_QUAL_CLASSES: classes,
          COLORTERM: "truecolor",
          ...(cell ? { SYTUI_RENDERER: "cell" } : {}),
        },
        steps: [
          ...(act === undefined ? [] : [afterDrawn({ send: act }, ready, SETTLED_QUIET_SECONDS)]),
          afterDrawn({ send: QUIT }, ready, SETTLED_QUIET_SECONDS),
        ],
        timeoutSeconds: 90,
        gapMs: 50,
      }),
    );
  }
  return runs.get(key);
}

const isRed = (rgba, at) =>
  rgba[at] === 255 && rgba[at + 1] === 0 && rgba[at + 2] === 0 && rgba[at + 3] === 255;

const SYNC_END = "\u001b[?2026l";
const CARD_RED = "#ff0000";

/**
 * The card's box on screen (device pixels) once the output up to `end` is drawn, or null when
 * nothing red shows: the union of the red cell backgrounds and of the red pixels the placements
 * alive at that point show (start cell + pixel offset + crop). A card at rest is cells with
 * image corners; a transformed card is one image.
 */
function composedBox(run, end) {
  const drawn = run.transcript.subarray(0, end);
  const box = { left: Infinity, top: Infinity, right: -1, bottom: -1 };
  const add = (left, top, right, bottom) => {
    box.left = Math.min(box.left, left);
    box.top = Math.min(box.top, top);
    box.right = Math.max(box.right, right);
    box.bottom = Math.max(box.bottom, bottom);
  };
  renderStyledCells(drawn, VIEWPORT).backgrounds.forEach((cells, row) => {
    cells.forEach((background, column) => {
      if (background !== CARD_RED) return;
      add(
        column * CELL.width,
        row * CELL.height,
        (column + 1) * CELL.width,
        (row + 1) * CELL.height,
      );
    });
  });
  const uploads = decodeRgbaUploads(drawn);
  for (const command of livePlacements(parseGraphicsStream(drawn).commands)) {
    const upload = uploads.get(command.imageId);
    if (upload === undefined) continue;
    const number = (name, fallback) => Number(command.keys[name] ?? fallback);
    const cropLeft = number("x", 0);
    const cropTop = number("y", 0);
    const cropRight = cropLeft + number("w", upload.width);
    const cropBottom = cropTop + number("h", upload.height);
    const originX = (command.col - 1) * CELL.width + number("X", 0) - cropLeft;
    const originY = (command.row - 1) * CELL.height + number("Y", 0) - cropTop;
    for (let y = cropTop; y < cropBottom; y += 1) {
      for (let x = cropLeft; x < cropRight; x += 1) {
        if (!isRed(upload.rgba, (y * upload.width + x) * 4)) continue;
        add(originX + x, originY + y, originX + x + 1, originY + y + 1);
      }
    }
  }
  if (box.right < 0) return null;
  return {
    left: box.left,
    top: box.top,
    width: box.right - box.left,
    height: box.bottom - box.top,
  };
}

/** The placements still on screen after `commands`: a delete takes its image's placements away. */
function livePlacements(commands) {
  const live = new Map();
  for (const command of commands) {
    if (command.action === "p" && command.row !== undefined) {
      live.set(`${String(command.imageId)}:${String(command.placementId)}`, command);
    } else if (command.action === "d") {
      const scope = String(command.keys.d ?? "a").toLowerCase();
      for (const [key, placed] of live) {
        const sameImage = scope === "a" || placed.imageId === command.imageId;
        const samePlacement =
          scope === "a" ||
          command.placementId === undefined ||
          placed.placementId === command.placementId;
        if (sameImage && samePlacement) live.delete(key);
      }
    }
  }
  return live.values();
}

/** The card's screen box after every completed frame of the run, in order. */
function boxes(run) {
  const text = run.transcript.toString("latin1");
  const ends = [];
  for (let at = text.indexOf(SYNC_END); at >= 0; at = text.indexOf(SYNC_END, at + 1)) {
    ends.push(at + SYNC_END.length);
  }
  assert.ok(ends.length > 0, "the run draws synchronized frames");
  return ends.map((end) => composedBox(run, end)).filter((box) => box !== null);
}

const first = (run) => boxes(run)[0];
const last = (run) => boxes(run).at(-1);
const near = (actual, expected, tolerance, message) =>
  assert.ok(
    Math.abs(actual - expected) <= tolerance,
    `${message}: ${actual} is not within ${tolerance} of ${expected}`,
  );
const centre = (box) => ({ x: box.left + box.width / 2, y: box.top + box.height / 2 });

/** The card moved by `dx`,`dy` logical pixels and kept its size. */
function assertMoved(box, rest, dx, dy) {
  near(box.left - rest.left, dx * DEVICE_PER_LOGICAL, 1, "horizontal move");
  near(box.top - rest.top, dy * DEVICE_PER_LOGICAL, 1, "vertical move");
  assert.equal(box.width, rest.width, "a move keeps the width");
  assert.equal(box.height, rest.height, "a move keeps the height");
}

/** The card grew by `factor` about its centre. */
function assertScaled(box, rest, factor) {
  near(box.width, rest.width * factor, 1, "scaled width");
  near(box.height, rest.height * factor, 1, "scaled height");
  near(centre(box).x, centre(rest).x, 1, "scaled about the horizontal centre");
  near(centre(box).y, centre(rest).y, 1, "scaled about the vertical centre");
}

void test("the untransformed card is the reference box", { skip }, () => {
  const rest = first(card(""));
  assert.ok(rest.width > 0 && rest.height > 0, JSON.stringify(rest));
  assert.deepEqual(last(card("")), rest, "an idle card does not move");
});

void test("translate-x-2 and -translate-x-2 move the surface right and left", { skip }, () => {
  const rest = first(card(""));
  assertMoved(first(card("translate-x-2")), rest, 8, 0);
  assertMoved(first(card("-translate-x-2")), rest, -8, 0);
});

void test("translate-y-1 moves the surface down", { skip }, () => {
  assertMoved(first(card("translate-y-1")), first(card("")), 0, 4);
});

void test("scale-105 grows the surface about its centre", { skip }, () => {
  assertScaled(first(card("scale-105")), first(card("")), 1.05);
});

void test("hover:scale-105 holds the rest box until the pointer is over the card", { skip }, () => {
  const rest = first(card(""));
  const run = card("hover:scale-105", { act: HOVER });
  assert.deepEqual(first(run), rest, "before the hover the card is at rest");
  assertScaled(last(run), rest, 1.05);
});

void test("active:scale-95 shrinks the surface while the press is held", { skip }, () => {
  const rest = first(card(""));
  const run = card("active:scale-95", { act: PRESS });
  assert.deepEqual(first(run), rest, "before the press the card is at rest");
  assertScaled(last(run), rest, 0.95);
});

void test("a translate transition moves the surface through intermediate boxes", { skip }, () => {
  const classes = "hover:translate-x-16 transition-transform duration-1000 ease-linear";
  const run = card(classes, { act: HOVER });
  const path = boxes(run);
  const rest = path[0];
  const end = path.at(-1);
  assertMoved(end, rest, 64, 0);
  const lefts = path.map((box) => box.left);
  assert.ok(
    lefts.some((left) => left > rest.left && left < end.left),
    `the transition passes through intermediate positions: ${lefts.join(",")}`,
  );
  for (let at = 1; at < lefts.length; at += 1) {
    assert.ok(lefts[at] >= lefts[at - 1], `the card never moves backwards: ${lefts.join(",")}`);
  }
});

void test(
  "hover:scale-105 with a transition grows the surface through intermediate widths",
  { skip },
  () => {
    const classes = "transition duration-1000 ease-linear hover:scale-105";
    const run = card(classes, { act: HOVER });
    const path = boxes(run);
    const rest = path[0];
    assert.deepEqual(rest, first(card("")), "before the hover the card is at rest");
    assertScaled(path.at(-1), rest, 1.05);
    const widths = path.map((box) => box.width);
    assert.ok(
      widths.some((width) => width > rest.width && width < path.at(-1).width),
      `the scale passes through intermediate widths: ${widths.join(",")}`,
    );
    for (let at = 1; at < widths.length; at += 1) {
      assert.ok(widths[at] >= widths[at - 1], `the card never shrinks: ${widths.join(",")}`);
    }
  },
);

const SPIN_GLYPHS = ["\u25dc", "\u25dd", "\u25de", "\u25df"];
const latin1 = (text) => Buffer.from(text).toString("latin1");

/** A run of the spinning fixture that stays up for seconds: a spinner redraws until it is stopped. */
function spinning() {
  if (!runs.has("spin")) {
    runs.set(
      "spin",
      runInPty([appNode() ?? "node", FIXTURE], {
        cols: VIEWPORT.columns,
        rows: VIEWPORT.rows,
        term: "xterm-kitty",
        env: { SYTUI_QUAL_CLASSES: "animate-spin", COLORTERM: "truecolor" },
        steps: [
          // Quit once the last glyph of the cycle was drawn, and not before the spin ran for a while.
          { at: 6, when: latin1(SPIN_GLYPHS[3]), send: QUIT, wait: 40 },
        ],
        timeoutSeconds: 90,
        gapMs: 50,
      }),
    );
  }
  return runs.get("spin");
}

void test(
  "animate-spin redraws the glyph on the Kitty route: successive captures differ",
  { skip },
  () => {
    const run = spinning();
    assert.equal(run.exit, 0, "Ctrl-C exits cleanly");
    // Capture k is the screen after the k-th glyph write; the glyph is on screen at every capture.
    const text = run.transcript.toString("utf8");
    const writes = [...text.matchAll(/[\u25dc-\u25df]/gu)];
    assert.ok(writes.length >= 8, `the glyph is redrawn over the run: ${writes.length} writes`);
    const glyphs = writes.map((match) => match[0]);
    assert.deepEqual(
      new Set(glyphs),
      new Set(SPIN_GLYPHS),
      "the whole quarter-turn cycle is drawn",
    );
    for (let at = 1; at < glyphs.length; at += 1) {
      assert.notEqual(glyphs[at], glyphs[at - 1], "a redraw changes the glyph");
    }
    const captures = [2, 3, 4, 5].map((count) => {
      const prefix = Buffer.from(text.slice(0, writes[count].index), "utf8");
      return renderCells(prefix, VIEWPORT).join("\n");
    });
    for (let at = 1; at < captures.length; at += 1) {
      assert.notEqual(
        captures[at],
        captures[at - 1],
        `capture ${at} differs from capture ${at - 1}`,
      );
    }
    for (const capture of captures) {
      assert.ok(
        SPIN_GLYPHS.some((glyph) => capture.includes(glyph)),
        "the spinner is on screen",
      );
    }
  },
);

void test("the cell route keeps the layout box under every transform class", { skip }, () => {
  const plain = renderCells(card("", { cell: true }).transcript, VIEWPORT);
  for (const classes of ["translate-x-2", "-translate-x-2", "translate-y-1", "scale-105"]) {
    assert.deepEqual(
      renderCells(card(classes, { cell: true }).transcript, VIEWPORT),
      plain,
      `${classes} leaves the cell screen unchanged`,
    );
  }
});
