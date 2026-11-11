import { describe, expect, it } from "vitest";

import { parseTailwindConfig, type TailwindConfig } from "../../src/core/tailwind-config.ts";

function requireConfig(
  input: unknown,
  options?: Parameters<typeof parseTailwindConfig>[1],
): TailwindConfig {
  const result = parseTailwindConfig(JSON.stringify(input), options);
  if (!result.ok) throw new Error(result.error.code);
  return result.value;
}

function parseSnapshot(
  input: unknown,
  options?: Parameters<typeof parseTailwindConfig>[1],
): ReturnType<typeof parseTailwindConfig> {
  return parseTailwindConfig(JSON.stringify(input), options);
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

  it("allows registered plugin declarations without evaluating code", () => {
    const config = requireConfig(
      { plugins: [{ handler: { registered: "safe-plugin" } }] },
      { registeredPluginIds: new Set(["safe-plugin"]) },
    );

    expect(config.plugins).toEqual([
      { id: "safe-plugin", kind: "registered", options: null, utilities: [], variants: [] },
    ]);
    expect(config.plugins[0]?.kind).toBe("registered");
  });

  it("rejects live objects before reflective inspection", () => {
    let traps = 0;
    const proxy = new Proxy(
      { theme: {} },
      {
        getPrototypeOf: () => {
          traps += 1;
          throw new Error("proxy trap");
        },
        ownKeys: () => {
          traps += 1;
          throw new Error("proxy trap");
        },
        get: () => {
          traps += 1;
          throw new Error("proxy trap");
        },
      },
    );
    expect(parseTailwindConfig(proxy)).toMatchObject({
      ok: false,
      error: { code: "SYTUI_BOUNDARY_MALFORMED_VALUE" },
    });
    expect(traps).toBe(0);
  });

  it("rejects malformed serialized snapshots and out-of-bounds paths", () => {
    expect(parseTailwindConfig("not json")).toMatchObject({
      ok: false,
      error: { code: "SYTUI_BOUNDARY_MALFORMED_VALUE" },
    });
    expect(parseSnapshot({ plugins: [{ handler: { registered: "unknown" } }] })).toMatchObject({
      ok: false,
      error: { code: "SYTUI_BOUNDARY_MALFORMED_VALUE" },
    });
    expect(parseSnapshot({ content: ["a".repeat(1_025)] })).toMatchObject({
      ok: false,
      error: { code: "SYTUI_BOUNDARY_MALFORMED_VALUE" },
    });
  });

  it("bounds preset depth, nodes, edges, and accumulated layers", () => {
    let nested: Record<string, unknown> = {};
    for (let index = 0; index < 34; index += 1) nested = { presets: [nested] };
    expect(parseSnapshot(nested)).toMatchObject({
      ok: false,
      error: { code: "SYTUI_BOUNDARY_LIMIT_EXCEEDED" },
    });
    expect(parseSnapshot({ presets: Array.from({ length: 2_049 }, () => ({})) })).toMatchObject({
      ok: false,
      error: { code: "SYTUI_BOUNDARY_LIMIT_EXCEEDED" },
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
