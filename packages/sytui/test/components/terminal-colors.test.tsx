import { createElement as h, type ReactElement } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { DEFAULT_THEME } from "../../src/core/style-theme.ts";
import { ThemeProvider } from "../../src/theme-provider/index.ts";
import { mount, unmountAll } from "./support.ts";

/** The palette entries the letter and its fill take. */
async function paletteOf(element: ReactElement): Promise<unknown[]> {
  const view = await mount(element, {
    columns: 10,
    rows: 5,
    painted: true,
    styleEnvironment: { colorDepth: "ansi16" },
  });
  const cell = view.cell("x");
  return [cell.foreground, cell.background];
}

const themed = (color: string, className: string): ReactElement =>
  h(
    ThemeProvider,
    { theme: { "--color-primary": color } },
    h("div", { className: `w-[4ch] ${className}` }, "x"),
  );

describe("the terminal's own colours", () => {
  afterEach(unmountAll);

  it("takes ansi16 words in an inline style", async () => {
    const letter = h("span", { style: { color: "ansi16-red" } }, "x");
    expect(await paletteOf(letter)).toEqual([1, null]);
    const fill = h("div", { style: { backgroundColor: "ansi256-21" } }, "x");
    expect(await paletteOf(fill)).toEqual([null, 4]);
  });

  it("takes them in an arbitrary utility", async () => {
    const className = "text-[ansi16-bright-red] bg-[ansi16-blue]";
    expect(await paletteOf(h("div", { className }, "x"))).toEqual([9, 4]);
  });

  it("takes them as a theme colour", async () => {
    expect(await paletteOf(themed("ansi16-red", "text-primary"))).toEqual([1, null]);
    expect(await paletteOf(themed("ansi16-green", "bg-primary"))).toEqual([null, 2]);
  });

  it("keeps them from the app's theme", async () => {
    const theme = {
      ...DEFAULT_THEME,
      tokens: { ...DEFAULT_THEME.tokens, foreground: "ansi16:red" },
    };
    const view = await mount(h("span", { className: "text-foreground" }, "x"), {
      columns: 10,
      rows: 3,
      theme,
      painted: true,
      styleEnvironment: { colorDepth: "ansi16" },
    });
    expect(view.cell("x").foreground).toBe(1);
  });

  it("colours a border with one", async () => {
    const view = await mount(h("div", { className: "border border-[ansi16-red] w-[4ch]" }, "x"), {
      columns: 10,
      rows: 5,
      painted: true,
      styleEnvironment: { colorDepth: "ansi16" },
    });
    expect(view.cell("┌").foreground).toBe(1);
  });
});
