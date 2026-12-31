import { createElement as h } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { TerminalSurface } from "../../src/components/index.ts";
import { styleContrastRatio } from "../../src/core/style-contrast.ts";
import { render, waitFor, type RenderResult } from "../../src/testing.ts";

const NAMES = ["black", "red", "green", "yellow", "blue", "magenta", "cyan", "white"];
// The plain and bright codes of SGR, then palette entries 0 to 15, each labelled by its code.
const SCRIPT = [
  ...[30, 90].map((base) =>
    NAMES.map((_, index) => `printf '\\033[${String(base + index)}mX\\033[0m'`).join(";"),
  ),
  [...Array.from({ length: 16 }).keys()]
    .map((index) => `printf '\\033[38;5;${String(index)}mX\\033[0m'`)
    .join(";"),
].join(";echo;");

const BACKGROUNDS = [40, 100]
  .map((base) =>
    NAMES.map((_, index) => `printf '\\033[${String(base + index)}mX\\033[0m'`).join(";"),
  )
  .join(";echo;");

let mounted: RenderResult | null = null;

/** The pane of `script` once it has printed everything, and the cells of each of its lines of X. */
async function printed(script: string, renderer: "cell" | "kitty"): Promise<RenderResult> {
  const app = await render(
    h(TerminalSurface, {
      command: "sh",
      args: ["-c", `${script}; echo; echo done; read x`],
      columns: 20,
      rows: 5,
    }),
    { columns: 30, rows: 8, renderer, styleEnvironment: { colorDepth: "truecolor" } },
  );
  mounted = app;
  await waitFor(() => expect(app.frame()).toContain("done"));
  return app;
}

/** The eight cells of each of the first two printed lines. */
function eights(app: RenderResult, key: "foreground" | "background"): unknown[] {
  const lines = app.frame().split("\n");
  const top = lines.findIndex((line) => line.includes("X".repeat(8)));
  return [top, top + 1].flatMap((row) => {
    const start = String(lines[row]).indexOf("X");
    return Array.from({ length: 8 }, (_, column) => app.cellAt(start + column, row)[key]);
  });
}

describe("the ANSI colours of a terminal pane", () => {
  afterEach(async () => {
    await mounted?.unmount();
    mounted = null;
  });

  it.each(["cell", "kitty"] as const)(
    "draws the sixteen backgrounds, on the %s route",
    async (renderer) => {
      const app = await printed(BACKGROUNDS, renderer);
      const sixteen = eights(app, "background");
      expect(sixteen).not.toContain(null);
      expect(new Set(sixteen.map((color) => JSON.stringify(color))).size).toBe(16);
    },
  );

  it("draws the six hues so that they read on black and on white", async () => {
    const app = await printed(SCRIPT, "cell");
    // The first eight are the plain codes; black and white are one of the two surfaces.
    const hues = eights(app, "foreground").slice(1, 7).map(String);
    const dim = hues.filter((color) =>
      ["#000000", "#ffffff"].some((surface) => Number(styleContrastRatio(color, surface)) < 3),
    );
    expect(dim).toEqual([]);
  });

  it.each(["cell", "kitty"] as const)("draws all sixteen, on the %s route", async (renderer) => {
    const app = await render(
      h(TerminalSurface, {
        command: "sh",
        args: ["-c", `${SCRIPT}; echo; echo done; read x`],
        columns: 20,
        rows: 5,
      }),
      { columns: 30, rows: 8, renderer, styleEnvironment: { colorDepth: "truecolor" } },
    );
    mounted = app;
    await waitFor(() => expect(app.frame()).toContain("done"));
    const lines = app.frame().split("\n");
    const colorsOf = (label: number, count: number): unknown[] => {
      const row = lines.findIndex((line) => line.includes("X".repeat(count))) + label;
      const start = String(lines[row]).indexOf("X");
      return Array.from(
        { length: count },
        (_, column) => app.cellAt(start + column, row).foreground,
      );
    };
    const plain = colorsOf(0, 8);
    const bright = colorsOf(1, 8);
    const sixteen = [...plain, ...bright];
    expect(new Set(sixteen.map((color) => JSON.stringify(color))).size).toBe(16);
    expect(sixteen).not.toContain(null);
    const byCode = lines.findIndex((line) => line.includes("X".repeat(16)));
    const first = String(lines[byCode]).indexOf("X");
    expect(sixteen).toEqual(
      Array.from({ length: 16 }, (_, column) => app.cellAt(first + column, byCode).foreground),
    );
  });
});
