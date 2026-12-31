import { createElement as h, type ReactElement } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { CodeBlock } from "../../src/components/code-block/index.ts";
import { componentThemeCss } from "../../src/components/shared/tokens.ts";
import { ThemeProvider } from "../../src/theme-provider/index.ts";
import { mount, unmountAll } from "./support.ts";

const RING = "#ff00ff";
const WARNING = "#00ffff";
const KEYWORD = "#123456";
const NUMBER = "#654321";

const code: ReactElement = h(CodeBlock, { code: "const a = 1;", language: "ts" });

/** The colors of the keyword and of the number, as painted. */
async function colors(theme?: string, element: ReactElement = code): Promise<readonly unknown[]> {
  const view = await mount(element, {
    columns: 30,
    rows: 6,
    painted: true,
    styleEnvironment: { colorDepth: "truecolor" },
    ...(theme === undefined ? {} : { tailwind: { theme } }),
  });
  const found = [view.cell("const").foreground, view.cell("1").foreground];
  await view.unmount();
  return found;
}

describe("the colors of code", () => {
  afterEach(unmountAll);

  it.each([
    ["componentThemeCss", componentThemeCss({ "--color-ring": RING, "--color-warning": WARNING })],
    ["its own @theme", `@theme { --color-ring: ${RING}; --color-warning: ${WARNING}; }`],
    [
      "names that lead to them",
      `@theme { --color-ring: var(--brand); --brand: ${RING}; --color-warning: var(--amber); --amber: ${WARNING}; }`,
    ],
  ])("are an app's own ring and warning when it names them with %s", async (_name, theme) => {
    expect(await colors(theme)).toEqual(["rgb(255,0,255)", "rgb(0,255,255)"]);
  });

  it("are a provider's ring and warning", async () => {
    const provided = h(ThemeProvider, {
      theme: { "--color-ring": RING, "--color-warning": WARNING },
      children: code,
    });
    expect(await colors(undefined, provided)).toEqual(["rgb(255,0,255)", "rgb(0,255,255)"]);
    expect(await colors(componentThemeCss(), provided)).toEqual([
      "rgb(255,0,255)",
      "rgb(0,255,255)",
    ]);
  });

  it.each([
    [
      "componentThemeCss",
      componentThemeCss({
        "--color-code-keyword": KEYWORD,
        "--color-code-number": NUMBER,
        "--color-ring": RING,
      }),
    ],
    [
      "its own @theme",
      `@theme { --color-ring: ${RING}; --color-code-keyword: ${KEYWORD}; --color-code-number: ${NUMBER}; }`,
    ],
  ])("are the two a theme sets with %s", async (_name, theme) => {
    expect(await colors(theme)).toEqual(["rgb(18,52,86)", "rgb(101,67,33)"]);
  });

  it("tell numbers from warnings without a theme", async () => {
    const warned = h("div", null, h("span", { className: "text-warning" }, "careful"), code);
    const view = await mount(warned, {
      columns: 30,
      rows: 8,
      painted: true,
      styleEnvironment: { colorDepth: "truecolor" },
    });
    expect(view.cell("1").foreground).not.toBe(view.cell("careful").foreground);
  });
});
