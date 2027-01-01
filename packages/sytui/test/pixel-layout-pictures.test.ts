// With `layout: "pixels"` a line is one pixel wide and takes no row of its own, so what components
// do to centre text and lines on the cell grid must not move them across one another.
import { describe, expect, it } from "vitest";
import { capture, type CapturedScreen } from "../src/testing-pixels.ts";
import { ptySupport } from "./pty/node-pty-test-helper.mjs";
import { supportsCanonicalNodeVersion } from "../../../scripts/release/release-package-contract.mjs";

const APP = new URL("./fixtures/pixel-layout-app.ts", import.meta.url);
const { nodePty } = await ptySupport(supportsCanonicalNodeVersion(process.versions.node));
const skip = nodePty === null || process.platform === "win32";

/** The pictures of a screen laid over one another, as red, green and blue per device pixel. */
function painted(screen: CapturedScreen): Uint8Array {
  const width = screen.columns * screen.cellWidth;
  const height = screen.rows * screen.cellHeight;
  const out = new Uint8Array(width * height * 3);
  for (const image of screen.images) {
    const left = image.column * screen.cellWidth + image.offsetX;
    const top = image.row * screen.cellHeight + image.offsetY;
    for (let y = Math.max(0, top); y < Math.min(height, top + image.height); y += 1) {
      for (let x = Math.max(0, left); x < Math.min(width, left + image.width); x += 1) {
        const sourceX = Math.floor(((x - left) * image.sourceWidth) / image.width);
        const sourceY = Math.floor(((y - top) * image.sourceHeight) / image.height);
        const from = (sourceY * image.sourceWidth + sourceX) * 4;
        const alpha = (image.rgba[from + 3] ?? 0) / 255;
        for (let channel = 0; channel < 3; channel += 1) {
          const to = (y * width + x) * 3 + channel;
          out[to] = (image.rgba[from + channel] ?? 0) * alpha + (out[to] ?? 0) * (1 - alpha);
        }
      }
    }
  }
  return out;
}

interface Band {
  readonly top: number;
  readonly bottom: number;
}

const COLORS = {
  red: [true, false, false],
  green: [false, true, false],
  blue: [false, false, true],
  white: [true, true, true],
} as const;

/** Whether the pixel that starts at `at` is `color`. */
const isColor = (pixels: Uint8Array, at: number, color: keyof typeof COLORS): boolean =>
  COLORS[color].every((full, channel) =>
    full ? (pixels[at + channel] ?? 0) > 150 : (pixels[at + channel] ?? 0) < 90,
  );

/** The smallest box round everything in `color`, leaving out what is less than `margin` from the edges. */
function boxOf(screen: CapturedScreen, color: keyof typeof COLORS, margin = 0) {
  const pixels = painted(screen);
  const width = screen.columns * screen.cellWidth;
  const box = { left: Infinity, right: -Infinity, top: Infinity, bottom: -Infinity };
  for (let at = 0; at < pixels.length; at += 3) {
    if (!isColor(pixels, at, color)) continue;
    const x = (at / 3) % width;
    const y = Math.floor(at / 3 / width);
    if (x < margin || x >= width - margin || y < margin || y >= 2 * screen.cellHeight - margin)
      continue;
    box.left = Math.min(box.left, x);
    box.right = Math.max(box.right, x + 1);
    box.top = Math.min(box.top, y);
    box.bottom = Math.max(box.bottom, y + 1);
  }
  return box;
}

/** The runs of pixel rows that hold `color`. */
function bands(screen: CapturedScreen, color: keyof typeof COLORS): readonly Band[] {
  const pixels = painted(screen);
  const width = screen.columns * screen.cellWidth;
  const found: { top: number; bottom: number }[] = [];
  for (let y = 0; y < screen.rows * screen.cellHeight; y += 1) {
    let holds = false;
    for (let x = 0; x < width && !holds; x += 1) {
      const at = (y * width + x) * 3;
      holds = isColor(pixels, at, color);
    }
    if (!holds) continue;
    const last = found.at(-1);
    if (last?.bottom === y) last.bottom = y + 1;
    else found.push({ top: y, bottom: y + 1 });
  }
  return found;
}

/** The run of rows in `color` at `index`, counted from the end when negative. */
function band(screen: CapturedScreen, color: keyof typeof COLORS, index = 0): Band {
  const found = bands(screen, color).at(index);
  if (found === undefined) throw new Error(`no ${color} run ${String(index)} on the screen`);
  return found;
}

/** Where the code block of `screen`, its largest picture, and its language label end. */
function blockAndLabelBottoms(screen: CapturedScreen): { block: number; label: number } {
  const [block, label] = screen.images
    .toSorted((a, b) => b.height - a.height)
    .map((image) => image.row * screen.cellHeight + image.offsetY + image.height);
  if (block === undefined || label === undefined) throw new Error("no block and label");
  return { block, label };
}

/** The rows with text in their cells. */
function textRows(screen: CapturedScreen): readonly number[] {
  return screen.cells.flatMap((row, at) =>
    row.some((cell) => cell.text.trim() !== "") ? [at] : [],
  );
}

async function shown(
  component: string,
  layout = "pixels",
  keys: readonly string[] = [],
  rows = 12,
  env: Readonly<Record<string, string>> = {},
): Promise<CapturedScreen> {
  const session = await capture(APP, {
    columns: component === "picker" ? 44 : 30,
    rows,
    cell: { width: 10, height: 20 },
    nodeArguments: ["--import", "tsx"],
    env: {
      SYTUI_TEST_COMPONENT: component,
      SYTUI_LAYOUT: layout,
      SYTUI_REDUCED_MOTION: "1",
      ...env,
    },
    ...(nodePty === null ? {} : { pty: nodePty }),
  });
  try {
    for (const key of keys) {
      await session.input(key);
      await session.settled();
    }
    return session.screen();
  } finally {
    await session.close();
  }
}

describe.skipIf(skip)('layout: "pixels"', () => {
  it("keeps a table's text in the middle of its row, clear of the lines", async () => {
    const screen = await shown("table");
    expect(bands(screen, "green")).toHaveLength(2);
    expect(bands(screen, "red")).toHaveLength(3);
    const under = band(screen, "green");
    const below = band(screen, "green", 1);
    const ada = band(screen, "red", 1);
    expect(under.top - band(screen, "red").bottom).toBeGreaterThanOrEqual(6);
    expect(band(screen, "red", 2).top - below.bottom).toBeGreaterThanOrEqual(6);
    const before = ada.top - under.bottom;
    const after = below.top - ada.bottom;
    expect(Math.min(before, after)).toBeGreaterThanOrEqual(6);
    expect(Math.abs(before - after)).toBeLessThanOrEqual(5);
  });

  it("keeps a Markdown table's text clear of its line", async () => {
    const screen = await shown("markdown");
    const line = band(screen, "green");
    expect(bands(screen, "red")).toHaveLength(2);
    expect(line.top - band(screen, "red").bottom).toBeGreaterThanOrEqual(4);
    expect(band(screen, "red", 1).top - line.bottom).toBeGreaterThanOrEqual(4);
  });

  it("draws a separator midway between what it parts", async () => {
    const screen = await shown("separator");
    const line = band(screen, "green");
    expect(bands(screen, "red")).toHaveLength(2);
    const before = line.top - band(screen, "red").bottom;
    const after = band(screen, "red", 1).top - line.bottom;
    expect(Math.min(before, after)).toBeGreaterThanOrEqual(6);
    expect(Math.abs(before - after)).toBeLessThanOrEqual(5);
  });

  it("centres an EmptyState's description under its title", async () => {
    const screen = await shown("empty", "cells");
    const middle = (color: "red" | "green"): number => {
      const box = boxOf(screen, color);
      return (box.left + box.right) / 2;
    };
    expect(Math.abs(middle("green") - middle("red"))).toBeLessThanOrEqual(2);
  });

  it("takes the text from under a translated box where it is drawn, not where layout put it", async () => {
    const screen = await shown("translated", "cells");
    expect(screen.cells[1]?.map((cell) => cell.text.padEnd(1)).join("")).toBe(
      " left half of t".padEnd(30),
    );
  });

  it.each(["notice", "popover"])("keeps a bordered %s's text off its border", async (component) => {
    const screen = await shown(component);
    const word = band(screen, "red");
    expect(word.top - band(screen, "green").top).toBeGreaterThanOrEqual(10);
    expect(band(screen, "green", -1).bottom - word.bottom).toBeGreaterThanOrEqual(10);
  });

  // The lines stay in the cells, so where they fall in the block depends on where it starts.
  it.each(["0", "4"])("keeps code %s pixels down inside its block", async (drop) => {
    const screen = await shown("code", "pixels", [], 12, { SYTUI_TEST_DROP: drop });
    const bottoms = blockAndLabelBottoms(screen);
    const rows = textRows(screen);
    expect(rows).toHaveLength(2);
    expect(Math.min(...rows) * screen.cellHeight).toBeGreaterThanOrEqual(bottoms.label);
    expect((Math.max(...rows) + 1) * screen.cellHeight).toBeLessThanOrEqual(bottoms.block);
  });

  it.each(["0", "4"])("keeps a diff's lines %s pixels down inside it", async (drop) => {
    const screen = await shown("diff", "pixels", [], 12, { SYTUI_TEST_DROP: drop });
    const bottom = Math.max(
      ...screen.images.map((image) => image.row * screen.cellHeight + image.offsetY + image.height),
    );
    const rows = textRows(screen);
    expect(rows).toHaveLength(2);
    expect((Math.max(...rows) + 1) * screen.cellHeight).toBeLessThanOrEqual(bottom);
  });

  it("draws the grip of a flat handle flat", async () => {
    const screen = await shown("grip", "cells");
    // The line is one pixel high; the other picture is the grip.
    const grip = screen.images.find((image) => image.height > 1);
    expect(grip?.width).toBeGreaterThanOrEqual(Number(grip?.height) * 1.5);
  });

  it("keeps a list off the input over it", async () => {
    const screen = await shown("autocomplete");
    // The caret is the first red thing, the item's words the last.
    const word = band(screen, "red", -1);
    expect(word.top - band(screen, "green", -1).bottom).toBeGreaterThanOrEqual(24);
  });

  it("keeps the dot of the picked colour inside its swatch", async () => {
    const screen = await shown("swatch");
    const swatch = band(screen, "blue");
    expect(bands(screen, "white")).toHaveLength(1);
    const dot = band(screen, "white");
    expect(Math.abs(dot.top + dot.bottom - swatch.top - swatch.bottom)).toBeLessThanOrEqual(4);
  });
});

describe.skipIf(skip)("text on a fill on the pixel route", () => {
  it("draws a pending button's spinner before the label, inside the button", async () => {
    const idle = await shown("idle", "cells");
    const pending = await shown("pending", "cells");
    const button = boxOf(pending, "blue");
    expect(button).toEqual(boxOf(idle, "blue"));
    const ink = boxOf(pending, "red");
    const label = boxOf(idle, "red");
    expect(ink.right).toBe(label.right);
    expect(label.left - ink.left).toBeGreaterThanOrEqual(8);
    expect(ink.left).toBeGreaterThan(button.left);
  });

  it("draws every digit of the focused part of a date on its highlight", async () => {
    const screen = await shown("date", "cells");
    // The ring of the field is green too, at its edges; the focused part alone is white: 12.
    const highlight = boxOf(screen, "green", 6);
    const digits = boxOf(screen, "white");
    expect(digits.left).toBeGreaterThanOrEqual(highlight.left);
    expect(digits.left - highlight.left).toBeLessThanOrEqual(3);
    // The caret stands after the digits, where the highlight ends.
    expect(Math.abs(digits.right - highlight.right)).toBeLessThanOrEqual(3);
    expect(highlight.right - highlight.left).toBeGreaterThanOrEqual(14);
    expect(digits.top).toBeGreaterThanOrEqual(highlight.top);
    expect(digits.bottom).toBeLessThanOrEqual(highlight.bottom);
  });
});

describe.skipIf(skip)("table rows without a line on the pixel route", () => {
  it("stand on their own cells, where their band is, the last one whole", async () => {
    const screen = await shown("lineless", "cells");
    // The header's words and its line take the first two rows of cells; the band of a body row is
    // its row of cells.
    const ada = band(screen, "red", 1);
    const lin = band(screen, "red", 2);
    expect(ada.top).toBeGreaterThanOrEqual(2 * screen.cellHeight);
    expect(ada.bottom).toBeLessThanOrEqual(3 * screen.cellHeight);
    expect(lin.bottom).toBeLessThanOrEqual(4 * screen.cellHeight);
    expect(lin.bottom - lin.top).toBe(ada.bottom - ada.top);
  });
});

describe.skipIf(skip)("a Markdown table in a box as wide as its content on the pixel route", () => {
  it("keeps every heading on one line", async () => {
    const screen = await shown("fit-markdown", "cells");
    // The headings and the one row.
    expect(bands(screen, "red")).toHaveLength(2);
  });
});

/** The ring's blue pixels of a screen: whether one is, and where all of them are. */
function ringPixels(screen: CapturedScreen): {
  readonly blue: (x: number, y: number) => boolean;
  readonly found: readonly { readonly x: number; readonly y: number }[];
} {
  const pixels = painted(screen);
  const width = screen.columns * screen.cellWidth;
  const blue = (x: number, y: number): boolean => {
    const at = (y * width + x) * 3;
    return (pixels[at] ?? 0) < 90 && (pixels[at + 1] ?? 0) < 90 && (pixels[at + 2] ?? 0) > 150;
  };
  const found: { x: number; y: number }[] = [];
  for (let y = 0; y < screen.rows * screen.cellHeight; y += 1) {
    for (let x = 0; x < width; x += 1) if (blue(x, y)) found.push({ x, y });
  }
  return { blue, found };
}

/** How deep the ring is where it crosses the middle of each side of its own bounds. */
function ringDepths(screen: CapturedScreen): readonly number[] {
  const { blue, found } = ringPixels(screen);
  const left = Math.min(...found.map((point) => point.x));
  const right = Math.max(...found.map((point) => point.x));
  const top = Math.min(...found.map((point) => point.y));
  const bottom = Math.max(...found.map((point) => point.y));
  const depth = (x: number, y: number, dx: number, dy: number): number => {
    let count = 0;
    while (count < 8 && blue(x + dx * count, y + dy * count)) count += 1;
    return count;
  };
  const middleX = Math.floor((left + right) / 2);
  const middleY = Math.floor((top + bottom) / 2);
  return [
    depth(left, middleY, 1, 0),
    depth(right, middleY, -1, 0),
    depth(middleX, top, 0, 1),
    depth(middleX, bottom, 0, -1),
  ];
}

describe.skipIf(skip)("a picker calendar on the pixel route", () => {
  it("draws the whole focus ring of a day in the corner of its grid", async () => {
    // Alt+ArrowDown opens, ArrowLeft goes to the first day of the last week.
    const screen = await shown("picker", "cells", ["\u001b[1;3B", "\u001b[D"], 24);
    const sides = ringDepths(screen);
    expect(Math.min(...sides)).toBeGreaterThanOrEqual(2);
    expect(Math.max(...sides) - Math.min(...sides)).toBeLessThanOrEqual(1);
  });
});

describe.skipIf(skip)("a small table on the pixel route", () => {
  it("gives every selected row one row of cells and keeps its boxes apart", async () => {
    const screen = await shown("small-table", "cells");
    // The two rows' fill, under the two rows of cells of the header.
    const fill = bands(screen, "blue");
    expect(Math.max(...fill.map((row) => row.bottom))).toBeLessThanOrEqual(5 * screen.cellHeight);
    // The header's box and one for each row.
    expect(bands(screen, "white")).toHaveLength(3);
  });
});

describe.skipIf(skip)("a small TokenInput on the pixel route", () => {
  it("is as high as one row while its tokens and text share it", async () => {
    const screen = await shown("tokens-row", "cells");
    expect(band(screen, "green", -1).bottom - band(screen, "green").top).toBeLessThanOrEqual(
      screen.cellHeight,
    );
  });

  it("keeps wrapped tokens and text off both edges", async () => {
    const screen = await shown("tokens-wrapped", "cells");
    expect(band(screen, "red").top - band(screen, "green").top).toBeGreaterThanOrEqual(10);
    expect(
      band(screen, "green", -1).bottom - band(screen, "red", -1).bottom,
    ).toBeGreaterThanOrEqual(10);
  });
});
