import { describe, expect, it } from "vitest";

import { parseTailwindConfig, type TailwindConfig } from "../src/tailwind-config.ts";

function requireConfig(
  input: unknown,
  options?: Parameters<typeof parseTailwindConfig>[1],
): TailwindConfig {
  const result = parseTailwindConfig(input, options);
  if (!result.ok) throw new Error(result.error.code);
  return result.value;
}

describe("Tailwind configuration boundary", () => {
  it("normalizes the supported Tailwind data model", () => {
    const config = requireConfig({
      theme: {
        colors: { brand: "#0af" },
        extend: { colors: { accent: "#f0a" } },
      },
      prefix: "tw-",
      important: "#app",
      content: { files: ["src/**/*.tsx"], relative: true },
      source: ["shared/**/*.ts"],
      safelist: ["text-brand", { pattern: "^bg-", variants: ["hover"] }],
      blocklist: ["container"],
      darkMode: ["class", ".dark"],
      utilities: {
        card: { display: "block", "--surface": "var(--color-surface)" },
      },
      plugins: [
        {
          name: "local-plugin",
          options: { enabled: true },
          utilities: [{ name: "prose", declarations: { "line-height": 1.5 } }],
          variants: { contrast: ".contrast &" },
        },
      ],
    });

    expect(config).toMatchObject({
      prefix: "tw-",
      important: "#app",
      content: { paths: ["src/**/*.tsx"], relative: true },
      source: { paths: ["shared/**/*.ts"], relative: false },
      darkMode: { mode: "class", selector: ".dark" },
      theme: { colors: { brand: "#0af", accent: "#f0a" } },
    });
    expect(config.safelist[1]).toEqual({ pattern: "^bg-", flags: "", variants: ["hover"] });
    expect(config.utilities).toEqual([
      {
        name: "card",
        declarations: { "--surface": "var(--color-surface)", display: "block" },
        variants: [],
      },
    ]);
    expect(config.plugins[0]).toMatchObject({
      id: "local-plugin",
      kind: "package",
      variants: [{ name: "contrast", selector: ".contrast &" }],
    });
  });

  it("merges presets in order and applies theme replace before extend", () => {
    const config = requireConfig({
      presets: [
        {
          theme: { colors: { base: "blue", shared: "first" } },
          prefix: "base-",
          plugins: ["base"],
        },
        {
          theme: { extend: { colors: { shared: "extended", added: "green" } } },
          plugins: ["second"],
        },
      ],
      theme: { colors: { shared: "replacement" }, extend: { colors: { final: "red" } } },
      plugins: ["local"],
    });

    expect(config.prefix).toBe("base-");
    expect(config.theme.colors).toEqual({
      final: "red",
      shared: "replacement",
    });
    expect(config.plugins.map((plugin) => plugin.id)).toEqual(["base", "second", "local"]);
    expect(Object.isFrozen(config)).toBe(true);
    expect(Object.isFrozen(config.theme)).toBe(true);
    expect(Object.isFrozen(config.plugins)).toBe(true);
  });

  it("allows registered plugin callbacks without invoking them", () => {
    let called = false;
    const plugin = () => {
      called = true;
    };
    const config = requireConfig(
      { plugins: [plugin] },
      { registeredFunctions: new Map([[plugin, "safe-plugin"]]) },
    );

    expect(config.plugins).toEqual([
      { id: "safe-plugin", kind: "registered", options: null, utilities: [], variants: [] },
    ]);
    expect(called).toBe(false);
    expect(parseTailwindConfig({ theme: { colors: { dynamic: plugin } } })).toMatchObject({
      ok: false,
      error: { code: "SYTUI_BOUNDARY_MALFORMED_VALUE" },
    });
  });

  it("rejects executable plugins, accessors, cycles, and out-of-bounds paths", () => {
    expect(parseTailwindConfig({ plugins: [() => undefined] })).toMatchObject({
      ok: false,
      error: { code: "SYTUI_BOUNDARY_MALFORMED_VALUE" },
    });
    const accessor: Record<string, unknown> = {};
    Object.defineProperty(accessor, "prefix", { get: () => "tw-" });
    expect(parseTailwindConfig(accessor)).toMatchObject({
      ok: false,
      error: { code: "SYTUI_BOUNDARY_MALFORMED_VALUE" },
    });
    const cycle: { theme?: unknown } = {};
    cycle.theme = cycle;
    expect(parseTailwindConfig(cycle)).toMatchObject({
      ok: false,
      error: { code: "SYTUI_BOUNDARY_LIMIT_EXCEEDED" },
    });
    expect(parseTailwindConfig({ content: ["a".repeat(1_025)] })).toMatchObject({
      ok: false,
      error: { code: "SYTUI_BOUNDARY_MALFORMED_VALUE" },
    });
  });

  it("keeps utility and source merges stable while replacing duplicate utility names", () => {
    const config = requireConfig({
      presets: [
        { source: ["b", "a"], utilities: [{ name: "card", declarations: { display: "block" } }] },
        { source: ["a", "c"], utilities: [{ name: "card", declarations: { display: "grid" } }] },
      ],
      source: ["d"],
      utilities: [{ name: "button", declarations: { display: "inline-flex" } }],
    });

    expect(config.source.paths).toEqual(["b", "a", "c", "d"]);
    expect(config.utilities.map((utility) => utility.name)).toEqual(["card", "button"]);
    expect(config.utilities[0]?.declarations.display).toBe("grid");
  });
});
