import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createElement as h, type CSSProperties, type ReactElement } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { render } from "../src/testing.ts";
import { ThemeProvider } from "../src/theme-provider/theme-provider.ts";
import { createClassPolicy } from "../src/react/direct/classes.ts";
import type { ClassContext } from "../src/react/direct/contract.ts";
import { createTailwindCompiler } from "../src/tailwind/compiler.ts";
import { encodeProgramRecord } from "../src/tailwind/contract.ts";
import { withComponentTheme } from "../src/tailwind/default-compiler.ts";
import { compileTailwindSnapshot } from "../src/tailwind/snapshot-compile.ts";

const SIZE = { columns: 24, rows: 4 };
const GREEN = "\u001b[38;2;0;255;0m";
const BLUE = "\u001b[38;2;0;0;255m";
const THEME = "@theme { --color-brand: #00ff00; --color-alias: var(--color-brand); }";

const directories: string[] = [];

const line = (style: CSSProperties, text = "x"): ReactElement => h("text", { style }, text);
const paint = async (
  element: ReactElement,
  theme = THEME,
): Promise<Awaited<ReturnType<typeof render>>> =>
  render(element, {
    ...SIZE,
    styleEnvironment: { colorDepth: "truecolor" },
    tailwind: { theme },
  });

/** The colour sequence a mounted screen draws `text` with. */
const inkOf = async (element: ReactElement, theme = THEME): Promise<string> => {
  const mounted = await paint(element, theme);
  const drawn = mounted.ansi();
  await mounted.unmount();
  return drawn;
};

/** The cells a box of `width` takes when the theme's `--spacing-box` is 32px. */
const columnsOf = async (width: string): Promise<number> => {
  const mounted = await paint(
    h("view", { style: { width }, "data-testid": "box" }, h("text", null, "x")),
    "@theme { --spacing-box: 32px; }",
  );
  const { width: cells } = mounted.getByTestId("box").rect;
  await mounted.unmount();
  return cells;
};

const fading = (color: string): ReactElement =>
  line({
    color,
    transitionProperty: "color",
    transitionDuration: "var(--motion-test)",
    transitionTimingFunction: "linear",
  });

describe("theme variables in inline styles", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    for (const directory of directories.splice(0)) rmSync(directory, { recursive: true });
  });

  it("resolves a colour of the app's theme, also through another variable", async () => {
    for (const name of ["--color-brand", "--color-alias"]) {
      expect(await inkOf(line({ color: `var(${name})` }))).toContain(`${GREEN}x`);
    }
  });

  it("resolves a colour of the default theme", async () => {
    const styled = await inkOf(line({ color: "var(--color-red-500)" }));
    const classed = await inkOf(h("text", { className: "text-red-500" }, "x"));
    expect(styled).toBe(classed);
  });

  it("resolves a theme variable named by the app's :root", async () => {
    const element = line({ color: "var(--own)" });
    expect(await inkOf(element, `${THEME} :root { --own: var(--color-brand); }`)).toContain(
      `${GREEN}x`,
    );
  });

  it.each<[string, { style?: CSSProperties; className?: string }]>([
    ["style", { style: { ["--own" as string]: "var(--color-brand)" } }],
    ["class", { className: "[--own:var(--color-brand)]" }],
  ])("resolves a custom property an ancestor hands down by %s", async (_, parent) => {
    const element = h("view", parent, line({ color: "var(--own)" }));
    expect(await inkOf(element)).toContain(`${GREEN}x`);
  });

  it("resolves a spacing variable, also inside calc()", async () => {
    expect(await columnsOf("var(--spacing-box)")).toBe(4);
    expect(await columnsOf("calc(var(--spacing-box) * 2)")).toBe(8);
    expect(await columnsOf("calc(var(--spacing) * 16)")).toBe(8);
  });

  it("times a transition by a theme variable", async () => {
    const mounted = await paint(fading("#000000"), "@theme { --motion-test: 1000ms; }");
    await mounted.rerender(fading("#00ff00"));
    await mounted.user.advanceTime(500);
    expect(mounted.ansi()).not.toContain(`${GREEN}x`);
    await mounted.user.advanceTime(600);
    expect(mounted.ansi()).toContain(`${GREEN}x`);
    await mounted.unmount();
  });

  it("follows a theme that changes and a dark theme that overrides", async () => {
    const sheet = ":root { --color-brand: #00ff00; } .dark { --color-brand: #0000ff; }";
    const styled = line({ color: "var(--color-brand)" });
    const scoped = (mode: "dark" | "light"): ReactElement =>
      h(ThemeProvider, { mode, theme: sheet }, styled);
    const mounted = await paint(scoped("light"), THEME);
    expect(mounted.ansi()).toContain(`${GREEN}x`);
    await mounted.rerender(scoped("dark"));
    expect(mounted.ansi()).toContain(`${BLUE}x`);
    await mounted.rerender(h(ThemeProvider, { theme: { "--color-brand": "#ff0000" } }, styled));
    expect(mounted.ansi()).toContain("\u001b[38;2;255;0;0mx");
    await mounted.unmount();
  });

  it("names the property, variable and element of each unknown variable", async () => {
    const directory = mkdtempSync(join(tmpdir(), "sytui-inline-variables-"));
    directories.push(directory);
    const path = join(directory, "events.jsonl");
    vi.stubEnv("SYTUI_LOG", `warn,file=${path}`);
    const mounted = await paint(line({ color: "var(--color-nope)" }));
    await mounted.rerender(line({ color: "var(--color-gone)" }));
    await mounted.unmount();
    const warnings = readFileSync(path, "utf8")
      .split("\n")
      .filter((entry) => entry.includes("SYTUI_CSS_UNRESOLVED_VARIABLE"))
      .map((entry): unknown => JSON.parse(entry));
    expect(warnings).toMatchObject(
      ["--color-nope", "--color-gone"].map((name) => ({
        property: "color",
        value: `var(${name})`,
        element: "text",
      })),
    );
  });

  it("reads nothing from the theme for styles without variables", async () => {
    const declareVariables = vi.fn<(names: readonly string[]) => void>();
    const compiler = await createTailwindCompiler();
    const policy = createClassPolicy({ compiler, encode: encodeProgramRecord, declareVariables });
    const context: ClassContext = { component: "view", element: "view", owner: "" };
    policy.admit("p-1 bg-red-500 shadow-md", context);
    policy.admitInline(JSON.stringify([{ property: "color", value: "#fff" }]), context);
    policy.flush();
    expect(declareVariables).not.toHaveBeenCalled();
  });

  it("declares a variable the precompiled snapshot lacks once the worker built it", async () => {
    const snapshot = await compileTailwindSnapshot({}, ["p-2"]);
    const compiler = await createTailwindCompiler({ ...withComponentTheme(), snapshot });
    const changed = new Promise<void>((resolve) => compiler.onChange(resolve));
    expect(compiler.themeVariables(["--color-red-500"])).toEqual({});
    await changed;
    expect(compiler.themeVariables([])).toHaveProperty(["--color-red-500"]);
  });
});
