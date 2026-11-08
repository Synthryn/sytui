import { describe, expect, it } from "vitest";
import { createStyleCompiler, DARK_THEME, type StyleTheme } from "@sytui/core";

import {
  Text,
  compileUIStyle,
  createElement,
  cx,
  jsx,
  lowerSemanticTree,
  lowerSemanticTreeWithMetadata,
  semanticArtifactsForScene,
  UIStyleInputError,
} from "../src/index.ts";
import { compileUIStyleCompilation } from "../src/types.ts";
import type { SemanticProjectionOptions } from "../src/semantic.ts";

function requireScene(result: ReturnType<typeof lowerSemanticTree>) {
  if (!result.ok) throw new Error(result.error.code);
  return result.value;
}

function firstNode(result: ReturnType<typeof lowerSemanticTree>) {
  const scene = requireScene(result);
  const node = scene.nodes[0];
  if (node === undefined) throw new Error("semantic node missing");
  return node;
}

function requireOk<T>(
  result:
    | { readonly ok: true; readonly value: T }
    | { readonly ok: false; readonly error: { readonly code: string } },
): T {
  if (!result.ok) throw new Error(result.error.code);
  return result.value;
}

function requireStyleError(value: unknown): UIStyleInputError {
  if (!(value instanceof UIStyleInputError)) throw new Error("style error type mismatch");
  return value;
}
type UtilityWarning = Parameters<NonNullable<SemanticProjectionOptions["onUtilityWarning"]>>[0];

const warningShape = ({ elementId: _elementId, elementKey: _key, ...rest }: UtilityWarning) => rest;

const compile = (strict: boolean) =>
  compileUIStyleCompilation(
    { utilities: "not-a-utility" },
    createStyleCompiler(),
    undefined,
    undefined,
    undefined,
    { strict },
  );

const baseOptions = {
  baseRevision: null,
  revision: 1n,
  sessionGeneration: 1n,
  viewport: { columns: 20, rows: 4 },
} as const;

describe("JSX style authoring integration", () => {
  it("keeps a pointer-focus opt-out out of the scene and on the interaction target", () => {
    const projected = lowerSemanticTreeWithMetadata(
      createElement("view", { id: "6" }, [
        createElement("view", {
          id: "7",
          style: { interaction: { focusable: true, pointerFocus: false } },
        }),
        createElement("view", { id: "8", style: { interaction: { focusable: true } } }),
      ]),
      baseOptions,
    );
    const metadata = requireOk(projected);
    const optedOut = metadata.scene.nodes.find((node) => node.id === "7");
    expect(optedOut?.style.interaction).toEqual({
      disabled: false,
      focusable: true,
      pointerEvents: "auto",
    });
    const artifacts = requireOk(
      semanticArtifactsForScene(
        metadata.scene,
        null,
        metadata.syntheticNodeIds,
        metadata.overlayInvokers,
        metadata.pointerFocusOptOuts,
      ),
    );
    const targets = artifacts.interaction.targets;
    expect(targets.find((target) => target.nodeId === 7n)).toMatchObject({
      focusable: true,
      pointerFocus: false,
    });
    expect(targets.find((target) => target.nodeId === 8n)).not.toHaveProperty("pointerFocus");
    expect(() =>
      compileUIStyle({ interaction: { pointerFocus: "no" } }, createStyleCompiler()),
    ).toThrowError(UIStyleInputError);
    // Variants compile into style; the opt-out lives only on the element's own interaction.
    expect(() =>
      compileUIStyle({ variant: { interaction: { pointerFocus: false } } }, createStyleCompiler()),
    ).toThrowError(UIStyleInputError);
  });

  it("lowers utilities and typed styles to the same semantic style", () => {
    const utility = jsx(Text, {
      id: "title",
      text: "same",
      style: { utilities: "fg-text bg-surface bold" },
    });
    const typed = jsx(Text, {
      id: "title",
      text: "same",
      style: {
        paint: { background: "surface", emphasis: ["bold"], foreground: "text" },
      },
    });

    const utilityStyle = firstNode(
      lowerSemanticTree(utility, { ...baseOptions, theme: DARK_THEME }),
    ).style;
    const typedStyle = firstNode(
      lowerSemanticTree(typed, { ...baseOptions, theme: DARK_THEME }),
    ).style;

    expect(utilityStyle).toEqual(typedStyle);
  });

  it("accepts className as a utility alias and composes it before explicit utilities", () => {
    const className = jsx(Text, {
      id: "class-name",
      text: "same",
      className: cx("fg-text bg-surface bold"),
    });
    const utilities = jsx(Text, {
      id: "class-name",
      text: "same",
      style: { utilities: "fg-text bg-surface bold" },
    });
    const merged = jsx(Text, {
      id: "merged-class-name",
      text: "merged",
      className: "bg-surface",
      style: { utilities: "bg-accent" },
    });

    expect(
      firstNode(lowerSemanticTree(className, { ...baseOptions, theme: DARK_THEME })).style,
    ).toEqual(firstNode(lowerSemanticTree(utilities, { ...baseOptions, theme: DARK_THEME })).style);
    expect(
      firstNode(lowerSemanticTree(merged, { ...baseOptions, theme: DARK_THEME })).style.paint,
    ).toMatchObject({ background: "dark-accent" });

    const aliased = jsx(Text, {
      id: "merged-theme-alias",
      text: "merged",
      className: cx("card"),
      style: { utilities: "bg-accent" },
    });
    const theme = { ...DARK_THEME, utilityAliases: { card: "bg-surface" } };
    expect(
      firstNode(lowerSemanticTree(aliased, { ...baseOptions, theme })).style.paint,
    ).toMatchObject({ background: "dark-accent" });

    const crossFamily = jsx(Text, {
      id: "merged-cross-family",
      text: "merged",
      className: "w-10",
      style: { utilities: "w-full" },
    });
    expect(
      firstNode(lowerSemanticTree(crossFamily, { ...baseOptions, theme: DARK_THEME })).style.layout
        .width,
    ).toEqual({ kind: "percent", basisPoints: 10_000 });
  });

  it("composes recipes, conditions, and variants before scene admission", () => {
    const theme: StyleTheme = {
      ...DARK_THEME,
      id: "jsx-style-recipe-theme",
      recipes: {
        badge: {
          base: { paint: { background: "surface" } },
          variants: [
            {
              name: "compact",
              style: { paint: { foreground: "accent" }, layout: { padding: 1 } },
              when: { conditions: ["compact"] },
            },
          ],
        },
      },
    };
    const recipe = jsx(Text, {
      id: "badge",
      text: "badge",
      style: {
        conditions: ["compact"],
        recipe: "badge",
        variant: { paint: { emphasis: ["bold"] } },
      },
    });
    const typed = jsx(Text, {
      id: "badge",
      text: "badge",
      style: {
        layout: { padding: 1 },
        paint: { background: "surface", emphasis: ["bold"], foreground: "accent" },
      },
    });

    const recipeStyle = firstNode(lowerSemanticTree(recipe, { ...baseOptions, theme })).style;
    const typedStyle = firstNode(lowerSemanticTree(typed, { ...baseOptions, theme })).style;

    expect(recipeStyle).toEqual(typedStyle);
  });

  it("keeps utility and typed styles equal across responsive and color paths", () => {
    const styleEnvironmentCases = [{}, { ascii: true, noColor: true }] as const;
    for (const styleEnvironment of styleEnvironmentCases) {
      for (const columns of [20, 80]) {
        const options = {
          ...baseOptions,
          styleEnvironment,
          viewport: { columns, rows: 4 },
        };
        const utility = jsx(Text, {
          id: "responsive",
          responsive: { narrowText: "narrow", wideText: "wide" },
          style: { utilities: "fg-text bg-surface bold" },
        });
        const typed = jsx(Text, {
          id: "responsive",
          responsive: { narrowText: "narrow", wideText: "wide" },
          style: {
            paint: { background: "surface", emphasis: ["bold"], foreground: "text" },
          },
        });
        expect(
          firstNode(lowerSemanticTree(utility, { ...options, theme: DARK_THEME })).style,
        ).toEqual(firstNode(lowerSemanticTree(typed, { ...options, theme: DARK_THEME })).style);
      }
    }
  });

  it("drops unknown utility tokens with a structured warning and rejects malformed style objects", () => {
    const unknownUtility = jsx(Text, {
      id: "unknown-utility",
      text: "kept",
      style: { utilities: "row not-a-utility" },
    });
    const warnings: UtilityWarning[] = [];
    const tolerant = lowerSemanticTree(unknownUtility, {
      ...baseOptions,
      onUtilityWarning: (diagnostic) => warnings.push(diagnostic),
    });
    expect(firstNode(tolerant).style.layout.direction).toBe("row");
    expect(warnings.map(warningShape)).toEqual([
      {
        token: "not-a-utility",
        element: "text",
        className: null,
        code: "SYTUI_STYLE_UNKNOWN_UTILITY",
        reason: "a recognized SyTUI utility",
        remedy: "repair the style value and retry",
      },
    ]);
    expect(warnings[0]?.elementId).toBeTypeOf("string");
    expect(
      lowerSemanticTree(unknownUtility, { ...baseOptions, strictUtilities: true }),
    ).toMatchObject({
      ok: false,
      error: { received: [expect.stringContaining("not-a-utility")] },
    });

    const unknownStyleKey = createElement("text", {
      style: { unexpected: true },
      text: "bad",
    });
    expect(lowerSemanticTree(unknownStyleKey, baseOptions)).toMatchObject({
      ok: false,
      error: { received: [expect.stringContaining("unexpected")] },
    });

    const invalidStyleValue = createElement("text", {
      style: { paint: { foreground: 42 } },
      text: "bad",
    });
    expect(lowerSemanticTree(invalidStyleValue, baseOptions)).toMatchObject({
      ok: false,
      error: { received: [expect.stringContaining("42")] },
    });
  });

  it("throws typed style diagnostics with the rejected path and remedy in strict mode", () => {
    let thrown: unknown;
    try {
      compile(true);
    } catch (cause: unknown) {
      thrown = cause;
    }

    const styleError = requireStyleError(thrown);
    expect(styleError).toBeInstanceOf(UIStyleInputError);
    expect(styleError).toMatchObject({
      code: "style-unknown-utility",
      path: "style.utilities",
      received: "not-a-utility",
      coreCode: "SYTUI_STYLE_UNKNOWN_UTILITY",
    });
    expect(styleError.message).toContain("choose");

    expect(() => compileUIStyle({ unexpected: true }, createStyleCompiler())).toThrowError(
      UIStyleInputError,
    );
    // Default mode drops the token instead of throwing.
    expect(() => compile(false)).not.toThrow();
  });

  it("validates className at the same bounded style boundary", () => {
    expect(() =>
      compileUIStyle(undefined, createStyleCompiler(), undefined, undefined, 42),
    ).toThrowError(UIStyleInputError);

    const warnings: { readonly token: string }[] = [];
    expect(() =>
      compileUIStyleCompilation(
        undefined,
        createStyleCompiler(),
        undefined,
        undefined,
        "not-a-utility",
        { warn: (diagnostic) => warnings.push(diagnostic) },
      ),
    ).not.toThrow();
    expect(warnings).toEqual([expect.objectContaining({ token: "not-a-utility" })]);

    let thrown: unknown;
    try {
      compileUIStyleCompilation(
        undefined,
        createStyleCompiler(),
        undefined,
        undefined,
        "not-a-utility",
        { strict: true },
      );
    } catch (cause: unknown) {
      thrown = cause;
    }
    expect(requireStyleError(thrown)).toMatchObject({
      code: "style-unknown-utility",
      path: "className",
      received: "not-a-utility",
    });
  });

  it("drops later conditional tokens that are unknown and strict mode rejects them", () => {
    const unknownConditional = jsx(Text, {
      id: "conditional-unknown",
      text: "bad",
      className: cx("row", "focus:not-a-utility"),
    });
    const warnings: UtilityWarning[] = [];
    const tolerant = lowerSemanticTree(unknownConditional, {
      ...baseOptions,
      onUtilityWarning: (diagnostic) => warnings.push(diagnostic),
    });
    expect(firstNode(tolerant).style.layout.direction).toBe("row");
    expect(warnings.map(warningShape)).toEqual([
      {
        token: "focus:not-a-utility",
        element: "text",
        className: "row focus:not-a-utility",
        code: "SYTUI_STYLE_UNKNOWN_UTILITY",
        reason: "a recognized SyTUI utility",
        remedy: "repair the style value and retry",
      },
    ]);
    expect(
      lowerSemanticTree(unknownConditional, { ...baseOptions, strictUtilities: true }),
    ).toMatchObject({
      ok: false,
      error: { received: [expect.stringContaining("not-a-utility")] },
    });

    const theme: StyleTheme = {
      ...DARK_THEME,
      id: "jsx-prefixed-alias-theme",
      tokens: { ...DARK_THEME.tokens, brand: "cyan" },
      utilityAliases: { card: "bg-brand border-brand" },
    };
    const compiled = compileUIStyle(
      { conditions: ["compact"] },
      createStyleCompiler({ theme }),
      { colorDepth: "ansi256", mouse: true },
      { focus: true, focusWithin: false, selected: false, active: false, disabled: false },
      cx("focus:ansi256:mouse:@compact:card", "bold"),
    );

    expect(compiled).toMatchObject({
      layout: { direction: "column" },
      paint: { background: "cyan", emphasis: ["bold"] },
    });
  });

  it("composes bounded state and capability prefixes around a theme alias", () => {
    const theme: StyleTheme = {
      ...DARK_THEME,
      id: "jsx-compound-alias-theme",
      tokens: { ...DARK_THEME.tokens, brand: "accent" },
      utilityAliases: { card: "bg-brand border-brand" },
    };
    const compiled = compileUIStyle(
      undefined,
      createStyleCompiler({ theme }),
      { colorDepth: "ansi256", mouse: true },
      { focus: true, focusWithin: false, selected: true, active: false, disabled: false },
      "focus:mouse:card selected:ansi256:card",
    );

    expect(compiled).toMatchObject({ paint: { background: "accent" } });
  });

  it("keeps nested custom aliases and token aliases on the public class path", () => {
    const theme: StyleTheme = {
      ...DARK_THEME,
      id: "jsx-nested-custom-alias-theme",
      tokens: { ...DARK_THEME.tokens, brand: "truecolor:ff0000" },
      tokenAliases: { primary: "brand" },
      utilityAliases: {
        card: "p-1 bg-primary border-primary",
        selectedCard: "selected:ansi256:card",
      },
    };
    const element = jsx(Text, {
      id: "nested-custom-alias",
      text: "card",
      className: cx("selectedCard", "ansi16:bg-surface"),
    });

    const rendered = firstNode(
      lowerSemanticTree(element, {
        ...baseOptions,
        theme,
        styleEnvironment: { colorDepth: "ansi16" },
      }),
    );

    expect(rendered.style.paint).toMatchObject({ background: "surface", foreground: "default" });
    expect(rendered.style.paint.foreground).not.toBe("truecolor:ff0000");
  });

  it("keeps capability fallbacks quiet when an inactive state branch cannot run", () => {
    const theme: StyleTheme = {
      ...DARK_THEME,
      id: "jsx-capability-fallback-theme",
      tokens: { ...DARK_THEME.tokens, brand: "truecolor:ff0000" },
    };
    const element = jsx(Text, {
      id: 9n,
      text: "fallback",
      className: cx("focus:ansi256:bg-brand", "bg-surface"),
    });

    const rendered = firstNode(
      lowerSemanticTree(element, {
        ...baseOptions,
        theme,
        styleEnvironment: { colorDepth: "ansi16" },
      }),
    );

    expect(rendered.style.paint.background).toBe("surface");
  });

  it("applies an explicit false recipe state and switches it on focus", () => {
    const theme: StyleTheme = {
      ...DARK_THEME,
      id: "jsx-false-state-recipe-theme",
      branches: {
        dark: { tokens: { text: "white", muted: "yellow", accent: "red" } },
      },
      recipes: {
        "focus-state": {
          base: { paint: { foreground: "text" } },
          variants: [
            {
              name: "unfocused",
              when: { state: { focus: false } },
              style: { paint: { foreground: "muted" } },
            },
            {
              name: "focused",
              when: { state: { focus: true } },
              style: { paint: { foreground: "accent" } },
            },
          ],
        },
      },
    };
    const element = jsx(Text, {
      id: 7n,
      text: "state",
      style: { recipe: "focus-state", interaction: { focusable: true } },
    });

    const unfocused = firstNode(lowerSemanticTree(element, { ...baseOptions, theme }));
    const focused = firstNode(
      lowerSemanticTree(element, { ...baseOptions, theme, focusedNodeId: 7n }),
    );

    expect(unfocused.style.paint.foreground).toBe("yellow");
    expect(focused.style.paint.foreground).toBe("red");
  });
});
