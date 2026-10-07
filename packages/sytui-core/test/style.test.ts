import { describe, expect, it } from "vitest";

import {
  compileStyle,
  DARK_THEME,
  DEFAULT_THEME,
  LIGHT_THEME,
  assessStyleContrast,
  styleContrastRatio,
  resolveTheme,
  StyleCompiler,
  toDeclaredStyle,
  toDeclaredStyleIR03,
  type AuthorStyle,
  type StyleCompilation,
  type StyleTheme,
  type StyleUtility,
} from "../src/style.ts";

function requireCompilation(result: ReturnType<typeof compileStyle>): StyleCompilation {
  if (!result.ok) throw new Error(result.error.code);
  return result.value;
}

function requireTheme(result: ReturnType<typeof resolveTheme>) {
  if (!result.ok) throw new Error(result.error.code);
  return result.value;
}

function resultCode(result: ReturnType<typeof compileStyle>): string {
  if (result.ok) return "ok";
  return result.error.code;
}

describe("SyTUI StyleIR and utility compiler", () => {
  it.each([
    ["w-px", "1px", { kind: "cells", value: 1 }],
    ["w-screen", "100vw", { kind: "percent", basisPoints: 10_000 }],
  ] as const)(
    "retains a layout approximation for %s without rejecting compilation",
    (utility, requested, width) => {
      const compilation = requireCompilation(compileStyle({ className: utility }));

      expect(compilation.ir.layout.width).toEqual(width);
      expect(compilation.layoutApproximations).toEqual([
        {
          property: "width",
          requested,
          utility,
          value: width,
        },
      ]);
      expect(compilation.richPaint).toBeDefined();
    },
  );

  it.each([
    ["h-px", "1px", { kind: "cells", value: 1 }],
    ["h-screen", "100vh", { kind: "percent", basisPoints: 10_000 }],
  ] as const)(
    "retains a layout height approximation for %s without rejecting compilation",
    (utility, requested, height) => {
      const compilation = requireCompilation(compileStyle({ className: utility }));

      expect(compilation.ir.layout.height).toEqual(height);
      expect(compilation.layoutApproximations).toEqual([
        {
          property: "height",
          requested,
          utility,
          value: height,
        },
      ]);
      expect(compilation.richPaint).toBeDefined();
    },
  );

  it("does not retain approximation evidence for exact cell identity cases", () => {
    const compilation = requireCompilation(compileStyle({ className: "w-20" }));
    expect(compilation.ir.layout.width).toEqual({ kind: "cells", value: 20 });
    expect(compilation.layoutApproximations).toEqual([]);
  });

  it.each([
    ["justify-start", { justify: "start" }],
    ["justify-center", { justify: "center" }],
    ["justify-end", { justify: "end" }],
    ["justify-between", { justify: "space-between" }],
    ["justify-around", { justify: "space-around" }],
    ["justify-evenly", { justify: "space-evenly" }],
    ["items-start", { align: "start" }],
    ["items-center", { align: "center" }],
    ["items-end", { align: "end" }],
    ["items-stretch", { align: "stretch" }],
  ] as const)("lowers %s to terminal alignment", (utility, expected) => {
    const compilation = requireCompilation(compileStyle({ className: utility }));
    expect(compilation.ir.layout).toMatchObject(expected);
  });

  it.each([
    ["flex-row", "row"],
    ["flex-col", "column"],
  ] as const)("lowers %s to the existing terminal direction", (utility, direction) => {
    const compilation = requireCompilation(compileStyle({ className: utility }));
    expect(compilation.ir.layout.direction).toBe(direction);
  });

  it("keeps direction aliases in authored source precedence", () => {
    const compilation = requireCompilation(
      compileStyle({ utilityGroups: ["flex-row", "flex-col"] }),
    );

    expect(compilation.ir.layout.direction).toBe("column");
  });

  it("keeps typed direction overrides above class aliases", () => {
    const compilation = requireCompilation(
      compileStyle({ className: "flex-row", style: { layout: { direction: "column" } } }),
    );

    expect(compilation.ir.layout.direction).toBe("column");
  });

  it("applies direction aliases through active variants without admitting nearby flex utilities", () => {
    const inactive = compileStyle({
      className: "flex-row hover:flex-col",
      state: { hover: false },
    });
    const active = compileStyle({
      className: "flex-row hover:flex-col",
      state: { hover: true },
      capabilities: { mouse: true },
    });

    expect(inactive).toMatchObject({ ok: true, value: { ir: { layout: { direction: "row" } } } });
    expect(active).toMatchObject({ ok: true, value: { ir: { layout: { direction: "column" } } } });
    for (const utility of ["flex-row-reverse", "flex-col-reverse"]) {
      expect(compileStyle({ className: utility })).toMatchObject({
        ok: false,
        error: { code: "SYTUI_STYLE_UNSUPPORTED_PROPERTY" },
      });
    }
  });

  it("keeps typed alignment overrides above class utilities", () => {
    const compilation = requireCompilation(
      compileStyle({
        className: "justify-center items-center",
        style: { layout: { justify: "end", align: "end" } },
      }),
    );

    expect(compilation.ir.layout.justify).toBe("end");
    expect(compilation.ir.layout.align).toBe("end");
  });

  it("keeps typed text alignment above class utilities", () => {
    const compilation = requireCompilation(
      compileStyle({
        className: "text-center",
        style: { layout: { textAlign: "end" } },
      }),
    );

    expect(compilation.ir.layout.textAlign).toBe("end");
  });

  it("keeps exact height percentages distinct from viewport approximations", () => {
    const compilation = requireCompilation(compileStyle({ className: "h-full" }));
    expect(compilation.ir.layout.height).toEqual({ kind: "percent", basisPoints: 10_000 });
    expect(compilation.layoutApproximations).toEqual([]);
  });

  it("validates unsupported width utilities before variant evaluation", () => {
    const rejected = compileStyle({ utilities: "hover:max-w-20", state: { hover: false } });
    expect(rejected).toMatchObject({
      ok: false,
      error: { code: "SYTUI_STYLE_UNSUPPORTED_PROPERTY" },
    });
  });

  it("validates unsupported height utilities before variant evaluation", () => {
    const rejected = compileStyle({ utilities: "hover:max-h-20", state: { hover: false } });
    expect(rejected).toMatchObject({
      ok: false,
      error: { code: "SYTUI_STYLE_UNSUPPORTED_PROPERTY" },
    });
  });

  it("validates sibling spacing before variant evaluation", () => {
    for (const utility of ["space-x-2", "space-y-2", "space-x-reverse", "space-y-reverse"]) {
      expect(
        compileStyle({ utilities: `hover:${utility}`, state: { hover: false } }),
      ).toMatchObject({ ok: false, error: { code: "SYTUI_STYLE_UNSUPPORTED_PROPERTY" } });
    }
  });

  it("exposes a typed utility vocabulary while retaining bounded runtime checks", () => {
    const utilities: readonly StyleUtility<"accent" | "surface" | "brand", "card">[] = [
      "col",
      "gap-1",
      "h-3",
      "min-h-2",
      "overflow-scroll",
      "focus:selected:bg-accent",
      "@compact:p-1",
      "focus:ansi256:card",
    ];

    const compilation = requireCompilation(
      compileStyle({
        theme: {
          ...DEFAULT_THEME,
          id: "typed-composed-utility-test",
          tokenAliases: { brand: "accent" },
          utilityAliases: { card: "bg-brand" },
        },
        utilities,
        state: { focus: true, selected: true },
        capabilities: { colorDepth: "ansi256" },
        conditions: ["compact"],
      }),
    );

    expect(compilation.ir.layout).toMatchObject({
      direction: "column",
      height: { kind: "cells", value: 3 },
      minHeight: 2,
      overflow: "scroll",
      padding: 1,
    });
    expect(compilation.ir.paint.background).toBe("dark-accent");
  });

  it("bounds only the second prefix while retaining typed first prefixes and bodies", () => {
    const utility: StyleUtility<"accent" | "surface" | "brand", "card"> = "focus:future:bg-accent";

    expect(utility).toBe("focus:future:bg-accent");
    expect(compileStyle({ utilities: utility })).toMatchObject({
      ok: false,
      error: { code: "SYTUI_STYLE_INVALID_VARIANT" },
    });
  });

  it("lowers typed styles and utilities to identical IR", () => {
    const typed: AuthorStyle = {
      layout: {
        direction: "row",
        width: { kind: "cells", value: 20 },
        gap: 2,
        padding: 1,
      },
      paint: { foreground: "text", background: "surface", emphasis: ["bold"] },
    };
    const typedCompilation = requireCompilation(compileStyle({ style: typed }));
    const utilityCompilation = requireCompilation(
      compileStyle({ utilities: "row w-20 gap-2 p-1 fg-text bg-surface bold" }),
    );

    expect(utilityCompilation.ir).toEqual(typedCompilation.ir);
    expect(utilityCompilation.style).toEqual(typedCompilation.style);
  });

  it("keeps family utility registration output structurally stable", () => {
    const compilation = requireCompilation(
      compileStyle({
        utilities:
          "row gap-2 p-1 w-4 h-3 overflow-hidden bold truncate disabled opacity-50 rounded-2 fg-accent bg-surface border-border",
      }),
    );

    expect(JSON.stringify(compilation.ir)).toBe(
      JSON.stringify({
        spec: { contractId: "DeclaredStyleIR", revision: "0.4" },
        layout: {
          direction: "row",
          width: { kind: "cells", value: 4 },
          height: { kind: "cells", value: 3 },
          gap: 2,
          padding: 1,
          justify: "start",
          align: "stretch",
          textAlign: "start",
          paddingTop: 1,
          paddingRight: 1,
          paddingBottom: 1,
          paddingLeft: 1,
          overflow: "clip",
          overflowX: "clip",
          overflowY: "clip",
          scrollbarWidth: 0,
          minWidth: null,
          minHeight: null,
        },
        paint: {
          foreground: "dark-accent",
          background: "surface",
          emphasis: ["bold"],
          border: "border",
          truncate: true,
        },
        interaction: { disabled: true, focusable: false, pointerEvents: "none" },
        glyphProfile: "unicode",
      }),
    );
  });

  it("preserves and validates the immutable DeclaredStyleIR 0.3 shape", () => {
    const compilation = requireCompilation(compileStyle({ utilities: "row text-center" }));
    const futureStyle = {
      ...compilation.ir,
      layout: { ...compilation.ir.layout, futureSentinel: "future" },
    };
    const legacy = toDeclaredStyleIR03(futureStyle);

    expect(compilation.ir.layout.textAlign).toBe("center");
    expect(legacy.spec).toEqual({ contractId: "DeclaredStyleIR", revision: "0.3" });
    expect(legacy.layout).toEqual({
      direction: "row",
      width: { kind: "auto" },
      height: { kind: "auto" },
      gap: 0,
      padding: 0,
      justify: "start",
      align: "stretch",
      paddingTop: 0,
      paddingRight: 0,
      paddingBottom: 0,
      paddingLeft: 0,
      overflow: "visible",
      overflowX: "visible",
      overflowY: "visible",
      scrollbarWidth: 0,
      minWidth: null,
      minHeight: null,
    });
    expect(legacy.layout).not.toHaveProperty("textAlign");
    expect(legacy.layout).not.toHaveProperty("futureSentinel");
    expect(Object.isFrozen(legacy)).toBe(true);
    expect(Object.isFrozen(legacy.spec)).toBe(true);
    expect(Object.isFrozen(legacy.layout)).toBe(true);
    expect(Object.isFrozen(legacy.layout.width)).toBe(true);
    expect(Object.isFrozen(legacy.layout.height)).toBe(true);
    expect(Object.isFrozen(legacy.paint)).toBe(true);
    expect(Object.isFrozen(legacy.paint.emphasis)).toBe(true);
    expect(Object.isFrozen(legacy.interaction)).toBe(true);
  });

  it("keeps exact axis padding identical across cell and rich profiles", () => {
    const input = { utilities: "p-1 px-2 pt-4", environment: { colorScheme: "dark" as const } };
    const cell = requireCompilation(
      compileStyle({
        ...input,
        capabilities: { colorDepth: "ansi256", mouse: false, reducedMotion: false },
      }),
    );
    const rich = requireCompilation(
      compileStyle({
        ...input,
        capabilities: { colorDepth: "truecolor", mouse: true, reducedMotion: false },
      }),
    );
    expect(rich.ir.layout).toMatchObject({
      padding: 1,
      paddingTop: 4,
      paddingRight: 2,
      paddingBottom: 1,
      paddingLeft: 2,
    });
    expect(cell.ir.layout).toEqual(rich.ir.layout);
  });

  it("retains hidden overflow and explicit visible axis overrides", () => {
    const result = requireCompilation(
      compileStyle({
        utilities: "overflow-hidden",
        style: {
          layout: {
            overflow: "scroll",
            overflowX: "visible",
            overflowY: "hidden",
            scrollbarWidth: 1,
          },
        },
      }),
    );

    expect(result.ir.layout).toMatchObject({
      overflow: "scroll",
      overflowX: "visible",
      overflowY: "hidden",
      scrollbarWidth: 1,
    });
  });

  it("accepts the Tailwind-compatible text colour alias", () => {
    const foreground = requireCompilation(compileStyle({ utilities: "text-text" }));
    const legacy = requireCompilation(compileStyle({ utilities: "fg-text" }));

    expect(foreground.ir.paint.foreground).toBe(legacy.ir.paint.foreground);
    expect(foreground.style).toEqual(legacy.style);
  });

  it("applies bounded hover enter and leave variants without changing idle output", () => {
    const compiler = new StyleCompiler();
    const idle = requireCompilation(
      compiler.compile({ utilities: "bg-surface hover:bg-accent", state: { hover: false } }),
    );
    const idleAgain = requireCompilation(
      compiler.compile({ utilities: "bg-surface hover:bg-accent", state: { hover: false } }),
    );
    const entered = requireCompilation(
      compiler.compile({
        utilities: "bg-surface hover:bg-accent",
        state: { hover: true },
        capabilities: { mouse: true },
      }),
    );
    const left = requireCompilation(
      compiler.compile({ utilities: "bg-surface hover:bg-accent", state: { hover: false } }),
    );

    expect(idle.ir.paint.background).toBe("surface");
    expect(idleAgain).toBe(idle);
    expect(entered.ir.paint.background).toBe("dark-accent");
    expect(left).toBe(idle);
  });

  it("lowers typed theme colors to each declared capability", () => {
    const theme: StyleTheme = {
      ...DEFAULT_THEME,
      id: "typed-color-style-test",
      tokens: { ...DEFAULT_THEME.tokens, vivid: "truecolor:ff0000" },
    };
    const truecolor = requireCompilation(
      compileStyle({ theme, style: { paint: { foreground: "vivid" } } }),
    );
    const ansi256 = requireCompilation(
      compileStyle({
        theme,
        style: { paint: { foreground: "vivid" } },
        environment: { colorDepth: "ansi256" },
      }),
    );
    const ansi16 = requireCompilation(
      compileStyle({
        theme,
        style: { paint: { foreground: "vivid" } },
        environment: { colorDepth: "ansi16" },
      }),
    );
    const monochrome = requireCompilation(
      compileStyle({
        theme,
        style: { paint: { foreground: "vivid" } },
        environment: { noColor: true },
      }),
    );

    expect(truecolor.ir.paint.foreground).toBe("truecolor:ff0000");
    expect(ansi256.ir.paint.foreground).toBe("ansi256:196");
    expect(ansi16.ir.paint.foreground).toBe("bright-red");
    expect(monochrome.ir.paint.foreground).toBe("default");
  });

  it("applies the documented precedence order", () => {
    const themeRecipe = {
      base: { paint: { background: "surface" } },
    };
    const componentVariant: AuthorStyle = { paint: { background: "raised" } };
    const compilation = requireCompilation(
      compileStyle({
        themeRecipe,
        componentVariant,
        utilities: "bg-accent",
        style: { paint: { background: "danger" } },
      }),
    );

    expect(compilation.style.paint.background).toBe("danger");
  });

  it("handles state, capability, and named condition variants", () => {
    const compilation = requireCompilation(
      compileStyle({
        utilities: "focus:bg-focus @compact:p-2 ansi256:bg-accent",
        state: { focus: true },
        capabilities: { colorDepth: "ansi256" },
        conditions: ["compact"],
      }),
    );

    expect(compilation.style.paint.background).toBe("dark-accent");
    expect(compilation.style.layout.padding).toBe(2);

    const customCondition = requireCompilation(
      compileStyle({
        utilities: "@app-shell:bg-accent",
        conditions: ["app-shell"],
      }),
    );
    expect(customCondition.style.paint.background).toBe("dark-accent");
  });

  it("resolves custom semantic aliases and direct terminal literals deterministically", () => {
    const theme: StyleTheme = {
      ...DEFAULT_THEME,
      id: "custom-style-contract",
      tokens: {
        ...DEFAULT_THEME.tokens,
        brand: "#12abef",
        panel: "surface",
      },
      tokenAliases: { accent: "brand" },
      utilityAliases: {
        card: "col h-3 min-h-2 overflow-scroll fg-accent bg-panel",
      },
    };
    const aliased = requireCompilation(
      compileStyle({
        theme,
        utilities: "card focus:bg-accent selected:inverse disabled:dim @compact:p-2",
        state: { focus: true, selected: true, disabled: true },
        conditions: ["compact"],
      }),
    );
    const literal = requireCompilation(
      compileStyle({ theme, style: { paint: { foreground: "#ff0000" } } }),
    );

    expect(aliased.ir).toMatchObject({
      layout: {
        height: { kind: "cells", value: 3 },
        minHeight: 2,
        overflow: "scroll",
        padding: 2,
      },
      paint: {
        background: "truecolor:12abef",
        foreground: "truecolor:12abef",
        emphasis: ["inverse", "dim"],
      },
    });
    expect(literal.ir.paint.foreground).toBe("truecolor:ff0000");
  });

  it("does not reuse a cached compilation after a configured theme changes", () => {
    const tokens = { ...DEFAULT_THEME.tokens, brand: "red" };
    const compiler = new StyleCompiler({
      theme: { ...DEFAULT_THEME, id: "mutable-theme-cache", tokens },
    });

    const first = requireCompilation(compiler.compile({ utilities: "fg-brand" }));
    tokens.brand = "blue";
    const second = requireCompilation(compiler.compile({ utilities: "fg-brand" }));

    expect(first.ir.paint.foreground).toBe("red");
    expect(second.ir.paint.foreground).toBe("blue");
    expect(second).not.toBe(first);
  });

  it("expands utility aliases and resolves token aliases", () => {
    const theme: StyleTheme = {
      ...DARK_THEME,
      tokens: { ...DARK_THEME.tokens, aliasColor: "accent" },
      tokenAliases: { aliasColor: "accent" },
      utilityAliases: { card: "p-2 bg-aliasColor border-border" },
    };
    const compilation = requireCompilation(compileStyle({ theme, utilities: "card" }));

    expect(compilation.utilities).toEqual(["p-2", "bg-aliasColor", "border-border"]);
    expect(compilation.ir.layout.padding).toBe(2);
    expect(compilation.ir.paint.background).toBe("dark-accent");
    expect(compilation.ir.paint.border).toBe("border");
  });

  it("preserves composed custom aliases and token aliases through fallbacks", () => {
    const theme: StyleTheme = {
      ...DARK_THEME,
      id: "composed-custom-alias-fallback-test",
      tokens: { ...DARK_THEME.tokens, brand: "truecolor:ff0000" },
      tokenAliases: { primary: "brand" },
      utilityAliases: { card: "p-2 bg-primary border-primary" },
    };
    const result = compileStyle({
      theme,
      utilities: "focus:ansi256:card ansi16:bg-surface",
      state: { focus: false },
      capabilities: { colorDepth: "ansi16" },
    });

    expect(requireCompilation(result)).toMatchObject({
      utilities: [
        "focus:ansi256:p-2",
        "focus:ansi256:bg-primary",
        "focus:ansi256:border-primary",
        "ansi16:bg-surface",
      ],
      ir: {
        layout: { padding: 0 },
        paint: { background: "surface", border: null },
      },
    });
  });

  it("lowers nested token aliases from a custom utility macro", () => {
    const theme: StyleTheme = {
      ...DARK_THEME,
      id: "nested-token-alias-test",
      tokens: { ...DARK_THEME.tokens, brand: "truecolor:ff0000" },
      tokenAliases: { primary: "brand" },
      utilityAliases: { card: "bg-primary border-primary" },
    };
    const compilation = requireCompilation(
      compileStyle({ theme, utilities: "card", environment: { colorDepth: "ansi16" } }),
    );

    expect(compilation.ir.paint).toMatchObject({
      background: "bright-red",
      border: "bright-red",
    });
  });

  it("rejects empty or oversized utility aliases before class expansion", () => {
    const empty = compileStyle({
      theme: { ...DARK_THEME, id: "empty-utility-alias-test", utilityAliases: { card: " \n\t" } },
    });
    const oversized = compileStyle({
      theme: {
        ...DARK_THEME,
        id: "oversized-utility-alias-test",
        utilityAliases: { card: Array.from({ length: 257 }, () => "p-1").join(" ") },
      },
    });

    expect(empty).toMatchObject({
      ok: false,
      error: { code: "SYTUI_STYLE_INVALID_VALUE" },
    });
    expect(oversized).toMatchObject({
      ok: false,
      error: { code: "SYTUI_STYLE_LIMIT_EXCEEDED" },
    });
  });

  it("normalizes multi-token utility groups before composed alias matching", () => {
    const theme: StyleTheme = {
      ...DARK_THEME,
      id: "composed-utility-group-test",
      tokenAliases: { primary: "accent" },
      utilityAliases: { card: "p-2 bg-primary" },
    };
    const inactive = compileStyle({
      theme,
      utilities: ["focus:ansi256:card ansi16:bg-surface", "border-border"],
      state: { focus: false },
      capabilities: { colorDepth: "ansi16" },
    });
    const active = compileStyle({
      theme,
      utilities: ["focus:ansi256:card", "ansi16:bg-surface"],
      state: { focus: true },
      capabilities: { colorDepth: "ansi16" },
    });

    const compilation = requireCompilation(inactive);
    expect(compilation.utilities).toEqual([
      "focus:ansi256:p-2",
      "focus:ansi256:bg-primary",
      "ansi16:bg-surface",
      "border-border",
    ]);
    expect(compilation.ir.layout.padding).toBe(0);
    expect(compilation.ir.paint.background).toBe("surface");
    expect(compilation.ir.paint.border).toBe("border");
    expect(active).toMatchObject({
      ok: false,
      error: { code: "SYTUI_STYLE_UNSUPPORTED_CAPABILITY" },
    });
  });

  it("rejects unresolved token aliases even when their composed utility is inactive", () => {
    const result = compileStyle({
      theme: {
        ...DARK_THEME,
        id: "invalid-composed-token-alias-test",
        tokenAliases: { primary: "missing" },
        utilityAliases: { card: "bg-primary" },
      },
      utilities: "focus:card",
      state: { focus: false },
    });

    expect(result).toMatchObject({
      ok: false,
      error: { code: "SYTUI_THEME_UNRESOLVED" },
    });
  });

  it("rejects unknown utilities, cycles, limits, and unsupported capabilities", () => {
    const unknown = compileStyle({ utilities: "not-a-utility" });
    const cycle = compileStyle({
      theme: { ...DEFAULT_THEME, utilityAliases: { first: "second", second: "first" } },
      utilities: "first",
    });
    const tooLarge = compileStyle({ utilities: "gap-999999" });
    const unavailable = compileStyle({
      utilities: "truecolor:bg-surface",
      capabilities: { colorDepth: "ansi16" },
    });
    const malformedAlias = compileStyle({
      theme: { ...DEFAULT_THEME, utilityAliases: { "bad:name": "p-1" } },
      utilities: "p-1",
    });
    const malformedNamedVariants = [
      "@:bg-surface",
      "@app:shell:bg-surface",
      "@app shell:bg-surface",
      "@app!shell:bg-surface",
      `@${"a".repeat(129)}:bg-surface`,
    ].map((utilities) => compileStyle({ utilities }));
    const malformedCondition = compileStyle({
      conditions: ["app:shell"],
      utilities: "bg-surface",
    });

    expect(unknown).toMatchObject({ ok: false, error: { code: "SYTUI_STYLE_UNKNOWN_UTILITY" } });
    expect(cycle).toMatchObject({ ok: false, error: { code: "SYTUI_STYLE_CYCLE" } });
    expect(tooLarge).toMatchObject({ ok: false, error: { code: "SYTUI_STYLE_LIMIT_EXCEEDED" } });
    expect(unavailable).toMatchObject({
      ok: false,
      error: { code: "SYTUI_STYLE_UNSUPPORTED_CAPABILITY" },
    });
    expect(malformedAlias).toMatchObject({
      ok: false,
      error: { code: "SYTUI_STYLE_INVALID_VARIANT" },
    });
    expect(malformedNamedVariants.map(resultCode)).toEqual([
      "SYTUI_STYLE_UNSUPPORTED_PROPERTY",
      "SYTUI_STYLE_INVALID_VARIANT",
      "SYTUI_STYLE_UNKNOWN_UTILITY",
      "SYTUI_THEME_UNRESOLVED",
      "SYTUI_THEME_UNRESOLVED",
    ]);
    expect(malformedCondition).toMatchObject({
      ok: false,
      error: { code: "SYTUI_STYLE_INVALID_VALUE" },
    });
  });

  it("rejects ambiguous colon-bearing theme names at admission", () => {
    const tokenName = compileStyle({
      theme: { ...DEFAULT_THEME, id: "colon-token-name", tokens: { "brand:light": "cyan" } },
      utilities: "bg-surface",
    });
    const aliasName = compileStyle({
      theme: {
        ...DEFAULT_THEME,
        id: "colon-alias-name",
        tokenAliases: { "primary:light": "accent" },
      },
      utilities: "bg-surface",
    });

    expect(tokenName).toMatchObject({
      ok: false,
      error: { code: "SYTUI_THEME_UNRESOLVED" },
    });
    expect(aliasName).toMatchObject({
      ok: false,
      error: { code: "SYTUI_THEME_UNRESOLVED" },
    });
  });

  it("validates conditional utility bodies before an unmatched variant can skip them", () => {
    const unknownLaterToken = compileStyle({
      utilities: "row focus:not-a-utility",
      state: { focus: false },
    });
    const unknownThemeToken = compileStyle({
      utilities: "selected:bg-not-declared",
      state: { selected: false },
    });
    const unknownAliasExpansion = compileStyle({
      theme: { ...DARK_THEME, utilityAliases: { card: "bg-not-declared" } },
      utilities: "focus:card",
      state: { focus: false },
    });

    expect(unknownLaterToken).toMatchObject({
      ok: false,
      error: { code: "SYTUI_STYLE_UNKNOWN_UTILITY" },
    });
    expect(unknownThemeToken).toMatchObject({
      ok: false,
      error: { code: "SYTUI_THEME_UNRESOLVED" },
    });
    expect(unknownAliasExpansion).toMatchObject({
      ok: false,
      error: { code: "SYTUI_THEME_UNRESOLVED" },
    });
  });

  it("does not reject unavailable capabilities for inactive composed variants", () => {
    const inactiveState = compileStyle({
      utilities: "focus:ansi256:bg-surface",
      state: { focus: false },
      capabilities: { colorDepth: "ansi16" },
    });
    const activeState = compileStyle({
      utilities: "focus:ansi256:bg-surface",
      state: { focus: true },
      capabilities: { colorDepth: "ansi16" },
    });
    const inactiveCondition = compileStyle({
      utilities: "@compact:mouse:bg-surface",
      conditions: [],
      capabilities: { colorDepth: "ansi16", mouse: false },
    });
    const aliasTheme: StyleTheme = {
      ...DEFAULT_THEME,
      id: "conditional-utility-alias-test",
      utilityAliases: { card: "ansi256:bg-surface" },
    };
    const inactiveAlias = compileStyle({
      theme: aliasTheme,
      utilities: "focus:card",
      state: { focus: false },
      capabilities: { colorDepth: "ansi16" },
    });
    const activeAlias = compileStyle({
      theme: aliasTheme,
      utilities: "focus:card",
      state: { focus: true },
      capabilities: { colorDepth: "ansi16" },
    });
    const inactiveCustomAlias = compileStyle({
      theme: {
        ...aliasTheme,
        id: "conditional-token-alias-test",
        tokens: { ...aliasTheme.tokens, brand: "accent" },
        tokenAliases: { primary: "brand" },
        utilityAliases: { card: "ansi256:bg-primary" },
      },
      utilities: "focus:card",
      state: { focus: false },
      capabilities: { colorDepth: "ansi16" },
      environment: { noColor: true },
    });

    expect(inactiveState).toMatchObject({ ok: true });
    expect(activeState).toMatchObject({
      ok: false,
      error: { code: "SYTUI_STYLE_UNSUPPORTED_CAPABILITY" },
    });
    expect(inactiveCondition).toMatchObject({ ok: true });
    expect(inactiveAlias).toMatchObject({ ok: true });
    expect(activeAlias).toMatchObject({
      ok: false,
      error: { code: "SYTUI_STYLE_UNSUPPORTED_CAPABILITY" },
    });
    const inactiveCustomCompilation = requireCompilation(inactiveCustomAlias);
    expect(inactiveCustomCompilation.ir.paint).toMatchObject({
      foreground: "default",
      background: "default",
    });
  });

  it("keeps an inactive capability variant from blocking a later fallback", () => {
    const fallback = compileStyle({
      utilities: "focus:ansi256:bg-surface ansi16:bg-accent",
      state: { focus: false },
      capabilities: { colorDepth: "ansi16" },
    });
    const reverseOrder = compileStyle({
      utilities: "ansi256:focus:bg-surface ansi16:bg-accent",
      state: { focus: false },
      capabilities: { colorDepth: "ansi16" },
    });

    expect(requireCompilation(fallback).ir.paint.background).toBe("dark-accent");
    expect(requireCompilation(reverseOrder).ir.paint.background).toBe("dark-accent");
  });

  it("gates composed capability aliases on state before admitting unsupported colors", () => {
    const theme: StyleTheme = {
      ...DARK_THEME,
      id: "composed-state-capability-fallback-test",
      tokens: { ...DARK_THEME.tokens, brand: "truecolor:ff0000" },
      tokenAliases: { primary: "brand" },
      utilityAliases: { card: "bg-primary border-primary" },
    };
    const variants = ["focus:ansi256:card", "ansi256:focus:card"] as const;

    for (const variant of variants) {
      const inactive = compileStyle({
        theme,
        utilities: `${variant} ansi16:bg-surface`,
        state: { focus: false },
        capabilities: { colorDepth: "ansi16" },
      });
      expect(inactive).toMatchObject({ ok: true });
      expect(requireCompilation(inactive).ir.paint).toMatchObject({
        background: "surface",
        border: null,
      });

      const active = compileStyle({
        theme,
        utilities: variant,
        state: { focus: true },
        capabilities: { colorDepth: "ansi16" },
      });
      expect(active).toMatchObject({
        ok: false,
        error: { code: "SYTUI_STYLE_UNSUPPORTED_CAPABILITY" },
      });
    }
  });

  it("still rejects an unavailable capability when a later composed variant is active", () => {
    const result = compileStyle({
      utilities: "focus:ansi256:bg-surface selected:ansi256:bg-accent",
      state: { focus: false, selected: true },
      capabilities: { colorDepth: "ansi16" },
    });

    expect(result).toMatchObject({
      ok: false,
      error: { code: "SYTUI_STYLE_UNSUPPORTED_CAPABILITY" },
    });
  });

  it("applies a composed capability variant when its state predicate matches", () => {
    const result = compileStyle({
      utilities: "focus:ansi256:bg-surface",
      state: { focus: true },
      capabilities: { colorDepth: "ansi256" },
    });

    expect(requireCompilation(result).ir.paint.background).toBe("surface");
  });

  it("skips an unmatched state recipe before its capability fallback", () => {
    const result = compileStyle({
      theme: {
        ...DARK_THEME,
        id: "state-before-capability-recipe",
        recipes: {
          card: {
            variants: [
              {
                name: "unfocused-truecolor",
                when: { state: { focus: false }, capabilities: { colorDepth: "truecolor" } },
                style: { paint: { background: "accent" } },
              },
            ],
          },
        },
      },
      recipe: "card",
      state: { focus: false },
      capabilities: { colorDepth: "ansi16" },
    });

    expect(result).toMatchObject({ ok: true });
    expect(requireCompilation(result).appliedVariants).toEqual([]);
  });

  it("evaluates every scalar state predicate for recipes and compound recipes", () => {
    const scalarStateKeys = [
      "focus",
      "focusWithin",
      "hover",
      "selected",
      "active",
      "disabled",
      "focusVisible",
      "visited",
      "target",
      "first",
      "last",
      "only",
      "odd",
      "even",
      "firstOfType",
      "lastOfType",
      "onlyOfType",
      "empty",
      "enabled",
      "checked",
      "indeterminate",
      "default",
      "required",
      "valid",
      "invalid",
      "inRange",
      "outOfRange",
      "placeholderShown",
      "autofill",
      "readOnly",
      "open",
      "optional",
      "userValid",
      "userInvalid",
      "inert",
    ] as const;

    for (const stateKey of scalarStateKeys) {
      const theme: StyleTheme = {
        ...DEFAULT_THEME,
        id: `recipe-${stateKey}`,
        recipes: {
          card: {
            base: { paint: { background: "surface" } },
            variants: [
              {
                name: "scalar",
                when: { state: { [stateKey]: true } },
                style: { paint: { background: "accent" } },
              },
            ],
            compoundVariants: [
              {
                name: "scalar-compound",
                when: { state: { [stateKey]: true } },
                style: { paint: { border: "accent" } },
              },
            ],
          },
        },
      };

      const active = requireCompilation(
        compileStyle({
          theme,
          recipe: "card",
          state: { [stateKey]: true },
        }),
      );
      expect(active.appliedVariants, stateKey).toEqual(["scalar", "scalar-compound"]);
      expect(active.ir.paint).toMatchObject({ background: "dark-accent", border: "dark-accent" });

      const inactive = requireCompilation(
        compileStyle({
          theme,
          recipe: "card",
          state: { [stateKey]: false },
        }),
      );
      expect(inactive.appliedVariants, stateKey).toEqual([]);
      expect(inactive.ir.paint).toMatchObject({ background: "surface", border: null });
    }
  });

  it("rejects relationship-shaped recipe state predicates instead of ignoring them", () => {
    const result = compileStyle({
      themeRecipe: {
        variants: [
          {
            when: { state: { group: { state: { hover: true } } } },
            style: { paint: { background: "accent" } },
          },
        ],
      },
    });

    expect(result).toMatchObject({
      ok: false,
      error: { code: "SYTUI_STYLE_UNSUPPORTED_PROPERTY" },
    });
  });

  it("evaluates state predicates before unavailable capability fallbacks", () => {
    const inactive = compileStyle({
      utilities: "ansi256:focus:bg-surface",
      state: { focus: false },
      capabilities: { colorDepth: "ansi16" },
    });
    const active = compileStyle({
      utilities: "ansi256:focus:bg-surface",
      state: { focus: true },
      capabilities: { colorDepth: "ansi16" },
    });

    expect(inactive).toMatchObject({ ok: true });
    expect(active).toMatchObject({
      ok: false,
      error: { code: "SYTUI_STYLE_UNSUPPORTED_CAPABILITY" },
    });
  });

  it("short-circuits every capability requirement after an inactive state predicate", () => {
    const inactive = compileStyle({
      utilities: "focus:mouse:ansi256:bg-surface",
      state: { focus: false },
      capabilities: { colorDepth: "ansi16", mouse: false },
    });
    const active = compileStyle({
      utilities: "focus:mouse:ansi256:bg-surface",
      state: { focus: true },
      capabilities: { colorDepth: "ansi16", mouse: false },
    });

    expect(inactive).toMatchObject({ ok: true });
    expect(active).toMatchObject({
      ok: false,
      error: { code: "SYTUI_STYLE_UNSUPPORTED_CAPABILITY" },
    });
  });

  it("keeps an explicit monochrome environment ahead of conflicting capabilities", () => {
    const compilation = requireCompilation(
      compileStyle({
        utilities: "mono:bg-surface",
        capabilities: { colorDepth: "truecolor" },
        environment: { colorDepth: "monochrome" },
      }),
    );

    expect(compilation.ir.paint.background).toBe("default");
  });

  it("adds monochrome state cues without dropping authored emphasis", () => {
    const states = [
      ["focus", { focus: true }, "inverse"],
      ["hover", { hover: true }, "inverse"],
      ["selected", { selected: true }, "inverse"],
      ["active", { active: true }, "inverse"],
      ["disabled", { disabled: true }, "dim"],
    ] as const;

    for (const [name, state, cue] of states) {
      const compilation = requireCompilation(
        compileStyle({
          style: { paint: { foreground: "text", background: "surface", emphasis: ["bold"] } },
          state,
          environment: { noColor: true },
        }),
      );

      expect(compilation.ir.paint.emphasis, name).toEqual(["bold", cue]);
      expect(compilation.style.paint.emphasis, name).toEqual(["bold", cue]);
    }

    const alreadyCued = requireCompilation(
      compileStyle({
        style: { paint: { emphasis: ["bold", "inverse"] } },
        state: { selected: true },
        environment: { colorDepth: "monochrome" },
      }),
    );
    expect(alreadyCued.ir.paint.emphasis).toEqual(["bold", "inverse"]);
  });

  it("keeps direct focus cues local instead of promoting focusWithin", () => {
    const focused = requireCompilation(
      compileStyle({ state: { focus: true }, environment: { colorDepth: "monochrome" } }),
    );
    const ancestor = requireCompilation(
      compileStyle({ state: { focusWithin: true }, environment: { colorDepth: "monochrome" } }),
    );

    expect(focused.ir.paint.emphasis).toEqual(["inverse"]);
    expect(ancestor.ir.paint.emphasis).toEqual([]);
  });

  it("reports deterministic contrast for explicit terminal colors", () => {
    const readable = assessStyleContrast("white", "black");
    const unreadable = assessStyleContrast("red", "blue");

    expect(readable.readable).toBe(true);
    expect(readable.ratio).toBeGreaterThan(4.5);
    expect(unreadable.readable).toBe(false);
    expect(styleContrastRatio("white", "black")).toBe(readable.ratio);
    expect(styleContrastRatio("default", "black")).toBeNull();

    const truecolor = assessStyleContrast("truecolor:ffffff", "truecolor:000000");
    expect(truecolor.readable).toBe(true);
    expect(truecolor.ratio).toBe(21);
  });

  it("marks malformed explicit color literals unreadable", () => {
    const malformed = assessStyleContrast("truecolor:zzzzzz", "black");
    const semantic = assessStyleContrast("unknown-surface", "black");

    expect(malformed.ratio).toBeNull();
    expect(malformed.readable).toBe(false);
    expect(semantic.ratio).toBeNull();
    expect(semantic.readable).toBe(true);
  });

  it("keeps the compiler cache bounded and reusable", () => {
    const compiler = new StyleCompiler({ maxCacheEntries: 2 });
    const first = compiler.compile({ utilities: "p-1" });
    const firstAgain = compiler.compile({ utilities: "p-1" });
    compiler.compile({ utilities: "p-2" });
    compiler.compile({ utilities: "p-3" });

    expect(requireCompilation(first)).toBe(requireCompilation(firstAgain));
    expect(compiler.cacheSize).toBe(2);
  });

  it("selects adaptive theme branches and preserves dark/light identities", () => {
    const dark = requireTheme(resolveTheme(DEFAULT_THEME, { colorScheme: "dark" }));
    const light = requireTheme(resolveTheme(DEFAULT_THEME, { colorScheme: "light" }));
    const fixedDark = requireTheme(resolveTheme(DARK_THEME));
    const fixedLight = requireTheme(resolveTheme(LIGHT_THEME));

    expect(dark.tokens.text).toBe("dark-text");
    expect(light.tokens.text).toBe("light-text");
    expect(fixedDark.mode).toBe("dark");
    expect(fixedLight.mode).toBe("light");
  });

  it("enforces NO_COLOR, ASCII glyphs, and disabled interaction safety", () => {
    const compilation = requireCompilation(
      compileStyle({
        utilities: "fg-text bg-surface border-accent",
        style: { interaction: { disabled: true, pointerEvents: "auto" } },
        environment: { noColor: true, ascii: true },
      }),
    );

    expect(compilation.style.paint.foreground).toBe("default");
    expect(compilation.style.paint.background).toBe("default");
    expect(compilation.style.interaction.pointerEvents).toBe("none");
    expect(compilation.ir.paint.border).toBe("default");
    expect(compilation.ir.glyphProfile).toBe("ascii");
    expect(compilation.glyphs.horizontal).toBe("-");
  });

  it("returns deeply immutable style results", () => {
    const compilation = requireCompilation(
      compileStyle({ utilities: "row grow bold", state: { focus: true } }),
    );

    expect(Object.isFrozen(compilation)).toBe(true);
    expect(Object.isFrozen(compilation.ir)).toBe(true);
    expect(Object.isFrozen(compilation.ir.layout)).toBe(true);
    expect(Object.isFrozen(compilation.ir.paint)).toBe(true);
    expect(Object.isFrozen(compilation.style)).toBe(true);
    expect(Object.isFrozen(compilation.style.layout)).toBe(true);
    expect(Object.isFrozen(compilation.style.paint)).toBe(true);
  });

  it("projects compiled paint into declared style records", () => {
    const compilation = requireCompilation(
      compileStyle({ utilities: "fg-text bg-surface border-accent bold" }),
    );
    const declared = toDeclaredStyle(compilation.ir);
    expect(declared.paint).toEqual({
      background: "surface",
      emphasis: ["bold"],
      foreground: "dark-text",
    });
    expect(compilation.ir.paint.border).toBe("dark-accent");
  });

  it("compiles rich paint intent and keeps its deterministic cell fallback", () => {
    const compilation = requireCompilation(
      compileStyle({
        style: {
          paint: {
            radius: 3,
            opacity: 0.5,
            gradient: {
              stops: [
                { position: 0, color: "surface" },
                { position: 10_000, color: "accent" },
              ],
            },
            shadow: {
              offset: { x: 1, y: -2 },
              blurRadius: 0,
              spread: 0,
              color: "black",
            },
          },
        },
      }),
    );

    expect(compilation.richPaint).toMatchObject({
      radius: 3,
      opacity: 0.5,
      gradient: {
        stops: [
          { position: 0, color: "black" },
          { position: 10_000, color: "cyan" },
        ],
      },
      shadow: { offset: { x: 1, y: -2 }, blurRadius: 0, spread: 0, color: "black" },
      cellFallback: {
        radius: 3,
        gradient: { kind: "solid", color: "default" },
        shadow: { kind: "hard", offset: { x: 1, y: -2 }, color: "black" },
        opacity: { kind: "preblend", value: 128 },
      },
    });
  });

  it("keeps the DeclaredStyleIR 0.4 payload scalar-only", () => {
    const compilation = requireCompilation(
      compileStyle({
        style: {
          paint: {
            radius: 2,
            gradient: { stops: [{ position: 0, color: "surface" }] },
            shadow: {
              offset: { x: 1, y: 1 },
              blurRadius: 0,
              spread: 0,
              color: "accent",
            },
            opacity: 0.5,
          },
        },
      }),
    );

    expect(compilation.ir.spec).toEqual({ contractId: "DeclaredStyleIR", revision: "0.4" });
    expect(compilation.ir.paint).toEqual({
      foreground: "default",
      background: "default",
      emphasis: [],
      border: null,
      truncate: false,
    });
    expect(compilation.richPaint.radius).toBe(2);
  });

  it("applies rich paint through utilities and recipes", () => {
    const theme: StyleTheme = {
      ...DEFAULT_THEME,
      id: "rich-style-recipe",
      recipes: {
        card: {
          base: {
            paint: {
              radius: 2,
              opacity: 0.75,
              gradient: { stops: [{ position: 0, color: "surface" }] },
            },
          },
        },
      },
    };
    const compilation = requireCompilation(
      compileStyle({ theme, recipe: "card", utilities: "rounded-4 opacity-50" }),
    );

    expect(compilation.richPaint).toMatchObject({ radius: 4, opacity: 0.5 });
    expect(compilation.richPaint.gradient?.stops).toEqual([{ position: 0, color: "black" }]);
  });

  it("rejects malformed rich paint before inactive variants can hide it", () => {
    const invalidGradient = compileStyle({
      theme: {
        ...DEFAULT_THEME,
        id: "invalid-rich-gradient",
        recipes: {
          card: {
            variants: [
              {
                when: { state: { focus: true } },
                style: {
                  paint: {
                    gradient: {
                      stops: [
                        { position: 500, color: "surface" },
                        { position: 100, color: "accent" },
                      ],
                    },
                  },
                },
              },
            ],
          },
        },
      },
      recipe: "card",
      state: { focus: false },
    });
    const invalidOpacity = compileStyle({ style: { paint: { opacity: 1.1 } } });

    expect(invalidGradient).toMatchObject({
      ok: false,
      error: { code: "SYTUI_STYLE_INVALID_VALUE" },
    });
    expect(invalidOpacity).toMatchObject({
      ok: false,
      error: { code: "SYTUI_STYLE_INVALID_VALUE" },
    });
  });
});
