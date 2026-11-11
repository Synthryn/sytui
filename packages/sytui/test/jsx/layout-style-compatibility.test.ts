import { describe, expect, it } from "vitest";

import { DARK_THEME, compileStyle, type StyleCompileInput } from "../../src/core/index.ts";

const STYLE_CORPUS: readonly {
  readonly name: string;
  readonly input: StyleCompileInput;
  readonly expected: Readonly<{
    readonly layout: Readonly<Record<string, unknown>>;
    readonly paint: Readonly<Record<string, unknown>>;
    readonly interaction: Readonly<Record<string, unknown>>;
  }>;
}[] = [
  {
    name: "row flow with fixed sizing and spacing",
    input: {
      theme: DARK_THEME,
      utilities: "row w-20 h-4 gap-1 p-1 overflow-clip",
    },
    expected: {
      layout: {
        direction: "row",
        width: { kind: "cells", value: 20 },
        height: { kind: "cells", value: 4 },
        gap: 1,
        padding: 1,
        overflow: "clip",
      },
      paint: {},
      interaction: {},
    },
  },
  {
    name: "column flow with intrinsic fraction and minimums",
    input: {
      theme: DARK_THEME,
      style: {
        layout: {
          direction: "column",
          width: { kind: "fraction", weight: 2 },
          height: { kind: "auto" },
          minWidth: 3,
          minHeight: 1,
          overflow: "scroll",
        },
      },
    },
    expected: {
      layout: {
        direction: "column",
        width: { kind: "fraction", weight: 2 },
        height: { kind: "auto" },
        minWidth: 3,
        minHeight: 1,
        overflow: "scroll",
      },
      paint: {},
      interaction: {},
    },
  },
  {
    name: "text paint and interaction state",
    input: {
      theme: DARK_THEME,
      style: {
        paint: { foreground: "text", background: "surface", emphasis: ["bold"] },
        interaction: { disabled: true, focusable: true, pointerEvents: "none" },
      },
    },
    expected: {
      layout: {},
      paint: { foreground: "dark-text", background: "surface", emphasis: ["bold"] },
      interaction: { disabled: true, focusable: true, pointerEvents: "none" },
    },
  },
];

function requireStyle(input: StyleCompileInput) {
  const result = compileStyle(input);
  if (!result.ok) throw new Error(result.error.code);
  return result.value;
}

describe("current layout and style compatibility corpus", () => {
  it("keeps representative style IR values stable and repeatable", () => {
    for (const fixture of STYLE_CORPUS) {
      const first = requireStyle(fixture.input);
      const second = requireStyle(fixture.input);
      expect(first.ir, fixture.name).toEqual(second.ir);
      expect(first.ir.layout, fixture.name).toMatchObject(fixture.expected.layout);
      expect(first.ir.paint, fixture.name).toMatchObject(fixture.expected.paint);
      expect(first.ir.interaction, fixture.name).toMatchObject(fixture.expected.interaction);
    }
  });
});
