import { describe, expect, it } from "vitest";
import { DARK_THEME, type StyleTheme } from "@sytui/core";

import { Text, jsx, lowerSemanticTree } from "../src/index.ts";

const options = {
  sessionGeneration: 1n,
  revision: 1n,
  baseRevision: null,
  viewport: { columns: 20, rows: 4 },
} as const;

function firstBackground(className: string, theme?: StyleTheme): string {
  const element = jsx(Text, { id: "card", text: "hello", className });
  const result = lowerSemanticTree(element, theme === undefined ? options : { ...options, theme });
  if (!result.ok) throw new Error(result.error.code);
  const node = result.value.nodes[0];
  if (node === undefined) throw new Error("semantic node missing");
  return node.style.paint.background;
}

function cardBackground(theme: StyleTheme): string {
  return firstBackground("card", theme);
}

function brandTheme(id: string, brand: string, utilityAliases = { card: "bg-brand" }): StyleTheme {
  return { ...DARK_THEME, id, tokens: { ...DARK_THEME.tokens, brand }, utilityAliases };
}

describe("style compilation across lowerings", () => {
  it("follows a changed theme object between frames", () => {
    expect(cardBackground(brandTheme("frame-a", "cyan"))).toBe("cyan");
    expect(cardBackground(brandTheme("frame-a", "magenta"))).toBe("magenta");
  });

  it("follows in-place mutation of an unfrozen theme between frames", () => {
    const theme = brandTheme("mutated", "cyan");
    expect(cardBackground(theme)).toBe("cyan");

    Object.assign(theme.tokens, { brand: "magenta" });

    expect(cardBackground(theme)).toBe("magenta");
  });

  it("follows a changed utility alias catalog on the same theme", () => {
    const aliases = { card: "bg-brand" };
    const theme = brandTheme("aliases", "cyan", aliases);
    expect(cardBackground(theme)).toBe("cyan");

    aliases.card = "bg-surface";

    expect(cardBackground(theme)).not.toBe("cyan");
  });

  it("does not leak a themed compilation into themeless lowerings", () => {
    expect(cardBackground(brandTheme("leak", "cyan"))).toBe("cyan");

    expect(firstBackground("bg-surface")).not.toBe("cyan");
  });
});
