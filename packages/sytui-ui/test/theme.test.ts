import {
  compileStyle,
  DEFAULT_THEME,
  type StyleAttribute,
  type StyleRecipe,
  type StyleState,
} from "@sytui/core";
import { cx, type ComposedClassName } from "@sytui/jsx";
import { describe, expect, it } from "vitest";

import {
  UI_THEME_CLASS_NAMES,
  UI_THEME_GLYPHS,
  UI_THEME_GLYPH_POLICY,
  UI_THEME_PRESET_NAMES,
  UI_THEME_PRESETS,
  UI_THEME_RECIPE_CONTRACTS,
  UI_THEME_RECIPE_NAMES,
  UI_THEME_RECIPES,
  UI_THEME_TYPOGRAPHY,
  inspectUIThemeRecipe,
  resolveUIThemeGlyph,
  uiThemePaintClassName,
  uiThemeStateClassName,
  uiThemeClassName,
  withUIThemeGlyphs,
  type UIThemeRecipeInspection,
  type UIThemeVisualState,
} from "../src/index.ts";
import { mergeUIClassName } from "../src/theme.ts";

function requireCompilation(result: ReturnType<typeof compileStyle>) {
  if (!result.ok) throw new Error(result.error.code);
  return result.value;
}

function requireInspection(
  result: ReturnType<typeof inspectUIThemeRecipe>,
): UIThemeRecipeInspection {
  if (!result.ok) throw new Error(result.error.code);
  return result.value;
}

const UI_THEME_STATE_INPUTS = {
  focus: { focus: true },
  focusWithin: { focusWithin: true },
  hover: { hover: true },
  selected: { selected: true },
  active: { active: true },
  disabled: { disabled: true },
} as const satisfies Readonly<Record<Exclude<UIThemeVisualState, "base">, Partial<StyleState>>>;

const UI_THEME_STATE_CUES = {
  focus: "inverse",
  focusWithin: "inverse",
  hover: "inverse",
  selected: "inverse",
  active: "inverse",
  disabled: "dim",
} as const satisfies Readonly<Record<Exclude<UIThemeVisualState, "base">, StyleAttribute>>;

function isUIThemeState(state: UIThemeVisualState): state is Exclude<UIThemeVisualState, "base"> {
  return state !== "base";
}

describe("@sytui/ui semantic theme glyphs", () => {
  it("declares border and selection roles with core ASCII fallbacks", () => {
    const theme = withUIThemeGlyphs(DEFAULT_THEME);
    const unicode = requireCompilation(compileStyle({ theme }));
    const ascii = requireCompilation(compileStyle({ theme, environment: { ascii: true } }));

    expect(UI_THEME_GLYPHS).toEqual({
      border: { unicode: "─", ascii: "-" },
      selection: { unicode: "▸", ascii: ">" },
    });
    expect(unicode.glyphs).toMatchObject({ border: "─", selection: "▸" });
    expect(ascii.glyphs).toMatchObject({ border: "-", selection: ">" });
  });

  it("adds UI recipes without replacing application recipes", () => {
    const applicationRecipe = {
      base: { paint: { foreground: "success" } },
    };
    const theme = withUIThemeGlyphs({
      ...DEFAULT_THEME,
      id: "ui-recipe-theme",
      recipes: { "ui-button": applicationRecipe } as Readonly<Record<string, StyleRecipe>>,
    });

    expect(theme.recipes?.["ui-input"]).toBeDefined();
    expect(theme.recipes?.["ui-status-failure"]).toBeDefined();
    expect(theme.recipes?.["ui-button"]).toBe(applicationRecipe);

    const compilation = requireCompilation(
      compileStyle({ theme, recipe: "ui-button", state: { focus: true } }),
    );
    expect(compilation.ir.paint.foreground).toBe("success");
    expect(compilation.ir.paint.background).toBe("default");
  });

  it("keeps recipe emphasis as a no-color focus and disabled fallback", () => {
    const theme = withUIThemeGlyphs(DEFAULT_THEME);
    const focused = requireCompilation(
      compileStyle({
        theme,
        recipe: "ui-button",
        state: { focus: true },
        environment: { ascii: true, noColor: true },
      }),
    );
    const disabled = requireCompilation(
      compileStyle({
        theme,
        recipe: "ui-button",
        state: { disabled: true },
        environment: { ascii: true, noColor: true },
      }),
    );

    expect(focused.ir.paint).toMatchObject({
      foreground: "default",
      background: "default",
      border: "default",
      emphasis: ["inverse"],
    });
    expect(disabled.ir.paint).toMatchObject({
      foreground: "default",
      background: "default",
      border: "default",
      emphasis: ["dim"],
    });
    expect(focused.ir.glyphProfile).toBe("ascii");
  });

  it("ships a complete surface and control recipe catalogue", () => {
    const theme = withUIThemeGlyphs(DEFAULT_THEME);

    expect(UI_THEME_RECIPE_NAMES).toHaveLength(17);
    expect(Object.keys(UI_THEME_RECIPES)).toEqual([...UI_THEME_RECIPE_NAMES]);
    for (const recipe of UI_THEME_RECIPE_NAMES) {
      expect(UI_THEME_CLASS_NAMES[recipe]).toBeTruthy();
      expect(requireCompilation(compileStyle({ theme, recipe })).ir).toBeDefined();
    }
  });

  it("ships distinct readable presets with an ASCII monochrome fallback", () => {
    const signatures = new Set<string>();
    expect(UI_THEME_PRESET_NAMES).toEqual(["dark", "light", "high-contrast", "distinctive"]);
    for (const name of UI_THEME_PRESET_NAMES) {
      const theme = UI_THEME_PRESETS[name];
      expect(theme.id).toBe(`sytui-${name}`);
      expect(Object.keys(theme.tokens)).toEqual(
        expect.arrayContaining(Object.keys(DEFAULT_THEME.tokens)),
      );
      const base = requireInspection(inspectUIThemeRecipe(theme, "ui-button"));
      expect(base.contrast.ratio).toBeGreaterThanOrEqual(4.5);
      for (const state of [{ focus: true }, { selected: true }, { active: true }]) {
        const stateInspection = requireInspection(
          inspectUIThemeRecipe(theme, "ui-button", { state }),
        );
        expect(stateInspection.contrast.ratio).toBeGreaterThanOrEqual(4.5);
      }
      expect(base.compilation.ir.paint.foreground).toMatch(
        /^(?:truecolor|ansi256|ansi16|default)/u,
      );
      expect(base.compilation.ir.paint.background).toMatch(
        /^(?:truecolor|ansi256|ansi16|default)/u,
      );
      expect(requireInspection(inspectUIThemeRecipe(theme, "ui-button")).compilation).toEqual(
        base.compilation,
      );
      const monochrome = requireInspection(
        inspectUIThemeRecipe(theme, "ui-button", {
          state: { focus: true },
          environment: { ascii: true, noColor: true },
        }),
      );
      expect(monochrome.compilation.ir.glyphProfile).toBe("ascii");
      expect(monochrome.compilation.ir.paint.emphasis).toContain("inverse");
      signatures.add(
        JSON.stringify({ paint: base.compilation.ir.paint, glyphs: base.compilation.glyphs }),
      );
    }
    expect(signatures).toHaveLength(UI_THEME_PRESET_NAMES.length);
  });

  it("keeps every advertised recipe state distinct without color", () => {
    const environment = { ascii: true, noColor: true } as const;
    expect(UI_THEME_RECIPE_CONTRACTS["ui-button"].states).toEqual([
      "base",
      "focus",
      "hover",
      "selected",
      "active",
      "disabled",
    ]);
    for (const presetName of UI_THEME_PRESET_NAMES) {
      const theme = UI_THEME_PRESETS[presetName];
      for (const name of UI_THEME_RECIPE_NAMES) {
        const contract = UI_THEME_RECIPE_CONTRACTS[name];
        const states = contract.states.filter(isUIThemeState);
        const baseRecipe = requireInspection(inspectUIThemeRecipe(theme, name, { environment }))
          .compilation.ir.paint;
        const baseClass = requireCompilation(
          compileStyle({ theme, utilities: UI_THEME_CLASS_NAMES[name], environment }),
        ).ir.paint;
        // lint-tests-allow vacuous-collection-assertion: Stateless recipes intentionally expose only the base state.
        for (const state of states) {
          const stateInput = UI_THEME_STATE_INPUTS[state];
          const recipePaint = requireInspection(
            inspectUIThemeRecipe(theme, name, { environment, state: stateInput }),
          ).compilation.ir.paint;
          const classPaint = requireCompilation(
            compileStyle({
              theme,
              utilities: UI_THEME_CLASS_NAMES[name],
              environment,
              state: stateInput,
            }),
          ).ir.paint;
          expect(recipePaint.emphasis).toContain(UI_THEME_STATE_CUES[state]);
          expect(classPaint.emphasis).toContain(UI_THEME_STATE_CUES[state]);
          expect(recipePaint).not.toEqual(baseRecipe);
          expect(classPaint).not.toEqual(baseClass);
        }
      }
    }
  });

  it("lets callers replace every first-party token and recipe", () => {
    const tokens: Record<string, string> = {};
    for (const name of Object.keys(DEFAULT_THEME.tokens)) tokens[name] = "truecolor:000000";
    tokens.text = "truecolor:ffffff";
    const recipes: Readonly<Record<string, StyleRecipe>> = {
      ...UI_THEME_PRESETS.dark.recipes,
      ...Object.fromEntries(
        UI_THEME_RECIPE_NAMES.map((name) => [
          name,
          {
            base: {
              paint: { foreground: "override-text", background: "override-surface" },
            },
          },
        ]),
      ),
    };
    const theme = withUIThemeGlyphs({
      ...UI_THEME_PRESETS.dark,
      id: "caller-overrides",
      tokens: {
        ...tokens,
        brand: "truecolor:ffffff",
        "override-text": "truecolor:ffffff",
        "override-surface": "truecolor:000000",
      },
      recipes,
    });

    const classCompilation = requireCompilation(
      compileStyle({ theme, utilities: UI_THEME_CLASS_NAMES["ui-button"] }),
    );
    expect(classCompilation.ir.paint).toMatchObject({
      foreground: "truecolor:ffffff",
      background: "truecolor:000000",
    });
    for (const name of UI_THEME_RECIPE_NAMES) {
      const compilation = requireCompilation(compileStyle({ theme, recipe: name }));
      expect(compilation.ir.paint).toMatchObject({
        foreground: "truecolor:ffffff",
        background: "truecolor:000000",
      });
    }
  });

  it("preserves state cues for selected, disabled, and monochrome surfaces", () => {
    const theme = withUIThemeGlyphs(DEFAULT_THEME);
    const selected = requireCompilation(
      compileStyle({ theme, recipe: "ui-menu", state: { selected: true } }),
    );
    expect(selected.ir.paint).toMatchObject({ background: "selection", emphasis: ["inverse"] });

    const disabled = requireCompilation(
      compileStyle({
        theme,
        recipe: "ui-dialog",
        state: { disabled: true },
        environment: { ascii: true, noColor: true },
      }),
    );
    expect(disabled.ir.paint).toMatchObject({
      foreground: "default",
      background: "default",
      border: "default",
      emphasis: ["dim"],
    });
    expect(disabled.ir.glyphProfile).toBe("ascii");
  });

  it("keeps hover state perceivable without colour", () => {
    const theme = withUIThemeGlyphs(DEFAULT_THEME);
    const hovered = requireCompilation(
      compileStyle({
        theme,
        recipe: "ui-checkbox",
        state: { hover: true },
        environment: { ascii: true, noColor: true },
      }),
    );

    // A checkbox has no frame of its own, so the inverse emphasis is the whole cue.
    expect(hovered.ir.paint).toMatchObject({
      foreground: "default",
      background: "default",
      emphasis: ["inverse"],
    });
    expect(UI_THEME_CLASS_NAMES["ui-checkbox"]).toContain("hover:inverse");
  });

  it("keeps active presses distinct from hover, focus, and selection in color mode", () => {
    const theme = withUIThemeGlyphs(DEFAULT_THEME);
    const compile = (state: Partial<StyleState>) =>
      requireCompilation(compileStyle({ theme, recipe: "ui-button", state })).ir.paint;
    const hover = compile({ hover: true });
    const focus = compile({ focus: true });
    const selected = compile({ selected: true });
    const active = compile({ active: true });

    expect(active).toMatchObject({
      background: selected.background,
      border: hover.border,
      emphasis: ["inverse", "underline"],
    });
    expect(active.background).not.toBe(focus.background);
    expect(active.border).not.toBe(selected.border);
  });

  it("keeps active presses distinct in monochrome recipe and utility paths", () => {
    const theme = withUIThemeGlyphs(DEFAULT_THEME);
    const environment = { ascii: true, noColor: true } as const;
    const recipePaint = (state: Partial<StyleState>) =>
      requireCompilation(compileStyle({ theme, recipe: "ui-button", state, environment })).ir.paint;
    const classPaint = (state: Partial<StyleState>) =>
      requireCompilation(
        compileStyle({ theme, utilities: UI_THEME_CLASS_NAMES["ui-button"], state, environment }),
      ).ir.paint;

    for (const paint of [recipePaint, classPaint]) {
      const active = paint({ active: true });
      expect(active.emphasis).toEqual(["inverse", "underline"]);
      expect(active).not.toEqual(paint({ focus: true }));
      expect(active).not.toEqual(paint({ hover: true }));
      expect(active).not.toEqual(paint({ selected: true }));
    }
  });

  it("keeps caller aliases when composing catalogue utilities", () => {
    const theme = {
      ...DEFAULT_THEME,
      id: "ui-alias-theme",
      utilityAliases: { card: "bg-danger p-1" },
    };
    const merged = mergeUIClassName(UI_THEME_CLASS_NAMES["ui-button"], "card");
    const compilation = requireCompilation(compileStyle({ theme, utilities: merged }));

    expect(merged).toContain("card");
    expect(compilation.style.paint.background).toBe("danger");
    expect(compilation.ir.layout.padding).toBe(1);
  });

  it("keeps composed aliases branded through recipe compilation", () => {
    const theme = withUIThemeGlyphs({
      ...DEFAULT_THEME,
      id: "ui-composed-alias-theme",
      utilityAliases: { card: "bg-danger p-1" },
    });
    const composed = cx("card", "bold");
    const merged = mergeUIClassName("row", composed);
    const branded: ComposedClassName | undefined = merged;
    const compilation = requireCompilation(
      compileStyle({ theme, recipe: "ui-button", utilities: merged }),
    );

    expect(branded).toBe("row card bold");
    expect(compilation.style.paint.background).toBe("danger");
    expect(compilation.style.paint.emphasis).toContain("bold");
  });

  it("exposes one deeply immutable contract for every catalogue recipe", () => {
    expect(Object.keys(UI_THEME_RECIPE_CONTRACTS)).toEqual([...UI_THEME_RECIPE_NAMES]);
    expect(UI_THEME_GLYPH_POLICY).toEqual({
      profile: "environment",
      asciiFallback: true,
      semantic: true,
    });
    expect(UI_THEME_TYPOGRAPHY.control).toEqual({ foregroundToken: "text", emphasis: [] });

    for (const name of UI_THEME_RECIPE_NAMES) {
      const contract = UI_THEME_RECIPE_CONTRACTS[name];
      expect(contract.name).toBe(name);
      expect(contract.className).toBe(UI_THEME_CLASS_NAMES[name]);
      expect(contract.recipe).toBe(UI_THEME_RECIPES[name]);
      expect(contract.states).toContain("base");
      expect(Object.isFrozen(contract)).toBe(true);
      expect(Object.isFrozen(contract.recipe)).toBe(true);
      expect(Object.isFrozen(contract.states)).toBe(true);
    }
  });

  it("supports an explicit catalogue paint opt-out without dropping caller utilities", () => {
    expect(uiThemeClassName("ui-button", { paint: false })).toBeUndefined();
    expect(uiThemeClassName("ui-button", { paint: false, source: "row bold" })).toBe("row bold");
    expect(uiThemeClassName("ui-button", { source: "truncate" })).toContain("bg-surface");
  });

  it("projects recipe paint and state cues without fixed collection geometry", () => {
    const paint = uiThemePaintClassName("ui-menu");
    const states = uiThemeStateClassName("ui-table");

    expect(paint).toContain("bg-surface");
    expect(paint).toContain("border-border");
    expect(paint).not.toContain("p-1");
    expect(states).toContain("focus:border-focus");
    expect(states).toContain("active:underline");
  });

  it("resolves semantic glyphs through explicit and ASCII profiles", () => {
    const theme = withUIThemeGlyphs(DEFAULT_THEME);

    expect(resolveUIThemeGlyph(theme, "selection")).toBe("▸");
    expect(resolveUIThemeGlyph(theme, "selection", { environment: { ascii: true } })).toBe(">");
    expect(resolveUIThemeGlyph(theme, "border", { profile: "ascii" })).toBe("-");
    expect(resolveUIThemeGlyph(theme, "selection", { profile: "unicode" })).toBe("▸");
  });

  it("inspects recipe state and contrast output across terminal profiles", () => {
    const theme = withUIThemeGlyphs({
      ...DEFAULT_THEME,
      id: "ui-inspection-theme",
      mode: "dark",
      branches: undefined,
      tokens: {
        ...DEFAULT_THEME.tokens,
        text: "white",
        surface: "black",
        focus: "yellow",
        selection: "blue",
        border: "blue",
      },
    });
    const focused = requireInspection(
      inspectUIThemeRecipe(theme, "ui-button", {
        state: { focus: true },
        environment: { colorDepth: "ansi16" },
      }),
    );
    expect(focused.contract.states).toContain("focus");
    expect(focused.compilation.ir.paint.emphasis).toContain("inverse");
    expect(focused.contrast.ratio).not.toBeNull();

    const monochrome = requireInspection(
      inspectUIThemeRecipe(theme, "ui-button", {
        state: { selected: true },
        environment: { ascii: true, noColor: true },
      }),
    );
    expect(monochrome.compilation.ir.glyphProfile).toBe("ascii");
    expect(monochrome.compilation.ir.paint).toMatchObject({
      foreground: "default",
      background: "default",
      border: "default",
    });
    expect(monochrome.compilation.ir.paint.emphasis).toContain("inverse");
    expect(monochrome.contrast.ratio).toBeNull();
  });
});
