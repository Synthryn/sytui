import { afterEach, describe, expect, it, vi } from "vitest";

import { DEFAULT_THEME, type StyleTheme } from "../../src/core/index.ts";

import { createElement } from "../../src/jsx/elements.ts";
import { StyleRetention } from "../../src/jsx/style-retention.ts";

function foregroundOf(retention: StyleRetention, text: string): unknown {
  const element = createElement("text", { style: { paint: { foreground: "brand" } }, text });
  return retention.resolveForHost(element).get("foreground")?.value;
}

function frozenTheme(id: string, brand: string): StyleTheme {
  return Object.freeze({
    ...DEFAULT_THEME,
    id,
    tokens: Object.freeze({ ...DEFAULT_THEME.tokens, brand }),
  });
}

function entriesCalledResolving(theme: StyleTheme, count: number): number {
  const retention = new StyleRetention({ theme });
  const entries = vi.spyOn(Object, "entries");
  for (let index = 0; index < count; index += 1) foregroundOf(retention, `node ${index}`);
  const calls = entries.mock.calls.length;
  entries.mockRestore();
  return calls;
}

describe("style retention theme keys", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("does not re-serialize a deeply frozen theme for every distinct node", () => {
    const mutable: StyleTheme = {
      ...DEFAULT_THEME,
      id: "theme-key-mutable",
      tokens: { ...DEFAULT_THEME.tokens, brand: "red" },
    };

    const mutableCalls = entriesCalledResolving(mutable, 20);
    const frozenCalls = entriesCalledResolving(frozenTheme("theme-key-frozen", "red"), 20);

    expect(frozenCalls).toBeLessThan(mutableCalls / 2);
  });

  it("keeps serving the same styling for a frozen theme across nodes", () => {
    const retention = new StyleRetention({ theme: frozenTheme("theme-key-stable", "red") });

    expect(foregroundOf(retention, "first")).toBe(foregroundOf(retention, "second"));
  });

  it("never memoizes a theme whose frozen shell holds a mutable token table", () => {
    const tokens: Record<string, string> = { ...DEFAULT_THEME.tokens, brand: "red" };
    const retention = new StyleRetention({
      theme: Object.freeze({ ...DEFAULT_THEME, id: "theme-key-shallow", tokens }),
    });

    const before = foregroundOf(retention, "shallow");
    tokens.brand = "green";

    expect(foregroundOf(retention, "shallow")).not.toEqual(before);
  });

  it("never memoizes a frozen theme that reads tokens through an accessor", () => {
    let brand = "red";
    const tokens = Object.freeze(
      Object.defineProperties(
        { ...DEFAULT_THEME.tokens },
        { brand: { get: () => brand, enumerable: true } },
      ),
    );
    const retention = new StyleRetention({
      theme: Object.freeze({ ...DEFAULT_THEME, id: "theme-key-accessor", tokens }),
    });

    const before = foregroundOf(retention, "accessor");
    brand = "green";

    expect(foregroundOf(retention, "accessor")).not.toEqual(before);
  });

  it("serializes a deeply frozen authored style once however many keys are asked for", () => {
    const retention = new StyleRetention();
    const style = Object.freeze({ paint: Object.freeze({ foreground: "red" }) });
    const element = createElement("text", { style, text: "frozen style" });

    retention.resolveForHost(element);
    const entries = vi.spyOn(Object, "entries");
    for (let index = 0; index < 20; index += 1) retention.resolutionKey(element);

    expect(entries).not.toHaveBeenCalled();
  });

  it("re-serializes a mutable authored style for every key", () => {
    const retention = new StyleRetention();
    const style = { paint: { foreground: "red" } };
    const before = retention.resolutionKey({
      ...createElement("text", { text: "m" }),
      props: { style },
    });

    style.paint.foreground = "green";

    expect(
      retention.resolutionKey({ ...createElement("text", { text: "m" }), props: { style } }),
    ).not.toBe(before);
  });
});
