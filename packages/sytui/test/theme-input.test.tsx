import { readFileSync } from "node:fs";
import { createElement, type ReactNode } from "react";
import { describe, expect, it } from "vitest";

import { defineTheme, type SytuiTheme } from "../src/index.ts";
import { styleContrastRatio } from "../src/core/style-contrast.ts";
import { createHostedApp } from "../src/react-app.ts";
import { at } from "../src/runtime/indexed.ts";
import { ThemeProvider } from "../src/theme-provider/index.ts";
import { createVirtualScreen } from "../src/testing-virtual-screen.ts";
import { appOptions, TestInput, TestOutput } from "./public-facade-fixtures.ts";

/** shadcn/ui's stock stylesheet, as its CLI writes it. */
const SHADCN_CSS = readFileSync(new URL("fixtures/shadcn-globals.css", import.meta.url), "utf8");

const RED = defineTheme({
  id: "red",
  mode: "adaptive",
  colorDepth: "truecolor",
  tokens: {
    canvas: "#200000",
    surface: "#200000",
    raised: "#200000",
    text: "#ff0000",
    muted: "#ff0000",
    heading: "#ff0000",
    accent: "#ff0000",
    focus: "#ff0000",
    selection: "#ff0000",
    border: "#ff0000",
    success: "#ff0000",
    warning: "#ff0000",
    danger: "#ff0000",
  },
  glyphs: {},
} satisfies SytuiTheme);

const SWATCHES = createElement(
  "div",
  { className: "flex flex-col w-4" },
  createElement("div", { className: "bg-popover text-popover-foreground" }, "a"),
  createElement("div", { className: "bg-input text-foreground" }, "b"),
  createElement("div", { className: "bg-primary text-card-foreground" }, "c"),
  createElement("div", { className: "bg-background text-muted-foreground" }, "d"),
);

const ROWS = createElement(
  "div",
  { className: "flex flex-col w-4" },
  createElement("div", { className: "bg-ring text-ring-foreground" }, "a"),
  createElement("div", { className: "bg-hover text-foreground" }, "b"),
);

/** The contrast of a painted cell, whose colours read `rgb(r,g,b)`. */
const contrastOf = (cell: Awaited<ReturnType<typeof cells>>[number] | undefined): number =>
  typeof cell?.fg === "string" && typeof cell.bg === "string"
    ? (styleContrastRatio(cell.fg, cell.bg) ?? 0)
    : 0;

async function cells(element: ReactNode, options: { theme?: SytuiTheme; css?: string } = {}) {
  const output = new TestOutput();
  output.columns = 20;
  output.rows = 6;
  const base = appOptions(new TestInput(), output);
  const app = createHostedApp({
    ...base,
    // The host reads `colorTerm`, which the public environment type leaves out.
    advanced: {
      ...base.advanced,
      environment: Object.assign({}, base.advanced?.environment, { colorTerm: "truecolor" }),
    },
    element,
    ...(options.theme === undefined ? {} : { theme: options.theme }),
    ...(options.css === undefined ? {} : { tailwind: { theme: options.css } }),
  });
  try {
    await app.start();
    await app.whenIdle();
    const screen = createVirtualScreen(output.columns, output.rows);
    screen.apply(Uint8Array.from(output.bytes));
    const { cells: painted } = screen.snapshot();
    return [0, 1, 2, 3].map((row) => {
      const cell = at(at(painted, row), 0);
      return { text: cell.text, fg: cell.foreground, bg: cell.background };
    });
  } finally {
    await app.close();
  }
}

describe("theme input", () => {
  it("draws shadcn's token names with no application theme", async () => {
    const [popover, input] = await cells(SWATCHES);
    expect(popover?.bg).not.toBeNull();
    expect(input?.bg).not.toBeNull();
  });

  it("takes the stock shadcn stylesheet as written", async () => {
    const [popover, input, primary, background] = await cells(SWATCHES, {
      css: SHADCN_CSS,
    });
    // The light `:root` block under a dark terminal gives the `.dark` values.
    expect(popover).toMatchObject({ bg: "rgb(23,23,23)", fg: "rgb(250,250,250)" });
    expect(input?.bg).not.toBeNull();
    expect(primary?.bg).toBe("rgb(229,229,229)");
    expect(background).toMatchObject({ bg: "rgb(10,10,10)", fg: "rgb(161,161,161)" });
  });

  it("keeps the default colour for a missing or self reference", async () => {
    const [, , plain] = await cells(SWATCHES);
    for (const value of ["var(--nope)", "var(--primary)", "var(--color-primary)"]) {
      const [, , primary] = await cells(SWATCHES, { css: `:root { --primary: ${value}; }` });
      expect(primary?.bg).toBe(plain?.bg);
    }
  });

  it("lets the app-wide theme option change the frame", async () => {
    const [popover, input, primary, background] = await cells(SWATCHES, { theme: RED });
    expect(popover).toMatchObject({ bg: "rgb(32,0,0)", fg: "rgb(255,0,0)" });
    expect(input?.bg).toBe("rgb(255,0,0)");
    expect(primary).toMatchObject({ bg: "rgb(255,0,0)", fg: "rgb(255,0,0)" });
    expect(background).toMatchObject({ bg: "rgb(32,0,0)", fg: "rgb(255,0,0)" });
  });

  it("keeps focused and hovered rows readable under the stock shadcn stylesheet", async () => {
    const element = createElement(
      ThemeProvider,
      { mode: "light" },
      createElement(ThemeProvider, { theme: SHADCN_CSS }, ROWS),
    );
    for (const painted of [await cells(ROWS, { css: SHADCN_CSS }), await cells(element)]) {
      expect(contrastOf(painted[0])).toBeGreaterThanOrEqual(4.5);
      expect(contrastOf(painted[1])).toBeGreaterThanOrEqual(4.5);
    }
  });

  it("keeps focused and hovered rows readable under a theme of the other lightness", async () => {
    const paper = defineTheme({
      ...RED,
      id: "paper",
      tokens: { ...RED.tokens, surface: "#ffffff", text: "#000000", focus: "#ffee88" },
    } satisfies SytuiTheme);
    const [focused, hovered] = await cells(ROWS, { theme: paper });
    expect(focused).toMatchObject({ bg: "rgb(255,238,136)", fg: "rgb(0,0,0)" });
    expect(hovered).toMatchObject({ bg: "rgb(204,204,204)", fg: "rgb(0,0,0)" });
  });

  it("renders a provider that only sets a mode", async () => {
    const [popover] = await cells(createElement(ThemeProvider, { mode: "dark" }, SWATCHES));
    expect(popover?.text).toBe("a");
  });

  it("names the prop that is invalid", async () => {
    await expect(
      cells(createElement(ThemeProvider, { theme: ".a { color: red }" }, "x")),
    ).rejects.toThrow("`theme`");
    await expect(
      cells(createElement(ThemeProvider, Object.fromEntries([["mode", "dim"]]), "x")),
    ).rejects.toThrow("`mode`");
  });

  it("names the limit when providers nest too deep", async () => {
    let tree: ReactNode = "x";
    for (let depth = 0; depth < 1024; depth += 1) tree = createElement(ThemeProvider, null, tree);
    await expect(cells(tree)).rejects.toThrow("1024");
    await expect(cells(tree)).rejects.toThrow("ThemeProvider");
  });
});
