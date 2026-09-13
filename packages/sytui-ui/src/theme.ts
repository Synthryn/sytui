import {
  assessStyleContrast,
  compileStyle,
  DEFAULT_THEME,
  type StyleAttribute,
  type StyleCompilation,
  type StyleEnvironment,
  type StyleRecipe,
  type StyleState,
  type StyleTheme,
  type ThemeGlyph,
} from "@sytui/core";
import { contractSuccess, type ContractResult } from "@sytui/spec";
import type { ComposedClassName } from "@sytui/jsx";

/** Stable names used by UI libraries for non-colour visual state. */
export type UIThemeGlyphName = "border" | "selection";

/** The profile used when a semantic glyph is projected to terminal text. */
export type UIThemeGlyphProfile = "environment" | "unicode" | "ascii";

/** State names that a catalogue recipe can expose to an inspector. */
export type UIThemeVisualState =
  | "base"
  | "focus"
  | "focusWithin"
  | "hover"
  | "selected"
  | "active"
  | "disabled";

/** Shared typography roles keep semantic text independent from terminal paint. */
export type UIThemeTypographyRole = "body" | "control" | "heading" | "loading" | "muted" | "status";

/** Whether a class-name helper contributes the catalogue's semantic paint. */
export interface UIThemeClassNameOptions {
  readonly paint?: boolean;
  readonly source?: string;
}

/** The environment-aware glyph contract shared by every catalogue recipe. */
export interface UIThemeGlyphPolicy {
  readonly profile: UIThemeGlyphProfile;
  readonly asciiFallback: boolean;
  readonly semantic: boolean;
}

/** Typed typography metadata exposed alongside the recipe contract. */
export interface UIThemeTypographyPolicy {
  readonly foregroundToken: string;
  readonly emphasis: readonly StyleAttribute[];
}

/** One immutable, inspectable visual contract for a catalogue recipe. */
export interface UIThemeRecipeContract {
  readonly name: UIThemeRecipeName;
  readonly className: string;
  readonly recipe: StyleRecipe;
  readonly states: readonly UIThemeVisualState[];
  readonly typography: UIThemeTypographyRole;
  readonly glyph: UIThemeGlyphPolicy;
}

/** Inputs for compiling and inspecting one recipe under a terminal profile. */
export interface UIThemeRecipeInspectionOptions {
  readonly state?: Partial<StyleState>;
  readonly environment?: StyleEnvironment;
  readonly minimumContrastRatio?: number;
}

/** A compiled recipe plus its deterministic readability assessment. */
export interface UIThemeRecipeInspection {
  readonly contract: UIThemeRecipeContract;
  readonly compilation: StyleCompilation;
  readonly contrast: ReturnType<typeof assessStyleContrast>;
}

export type UIThemeRecipeInspectionResult = ContractResult<UIThemeRecipeInspection>;

/**
 * A component-level visual cue. Components carry this name through the
 * element tree; the active theme and host decide which terminal glyph it
 * represents.
 */
export interface UIThemeGlyphProps {
  readonly glyph?: UIThemeGlyphName;
}

/** Names of the bounded recipes supplied by the UI component catalogue. */
export type UIThemeRecipeName =
  | "ui-surface"
  | "ui-panel"
  | "ui-dialog"
  | "ui-menu"
  | "ui-table"
  | "ui-status"
  | "ui-error"
  | "ui-loading"
  | "ui-disabled"
  | "ui-button"
  | "ui-input"
  | "ui-radio"
  | "ui-checkbox"
  | "ui-switch"
  | "ui-status-empty"
  | "ui-status-loading"
  | "ui-status-failure";

/** Stable recipe names third-party component libraries can use directly. */
export const UI_THEME_RECIPE_NAMES: readonly UIThemeRecipeName[] = Object.freeze([
  "ui-surface",
  "ui-panel",
  "ui-dialog",
  "ui-menu",
  "ui-table",
  "ui-status",
  "ui-error",
  "ui-loading",
  "ui-disabled",
  "ui-button",
  "ui-input",
  "ui-radio",
  "ui-checkbox",
  "ui-switch",
  "ui-status-empty",
  "ui-status-loading",
  "ui-status-failure",
]);

/**
 * Stable utility compositions used by the catalogue's built-in surfaces.
 * They deliberately use semantic tokens and state variants, so a caller's
 * theme controls the colours while NO_COLOR still retains emphasis cues.
 */
export const UI_THEME_CLASS_NAMES: Readonly<Record<UIThemeRecipeName, string>> = Object.freeze({
  "ui-surface": "col p-1 bg-surface fg-text disabled:dim disabled:fg-muted",
  "ui-panel": "col gap-1 p-1 bg-surface fg-text border-border disabled:dim disabled:fg-muted",
  "ui-dialog":
    "col gap-1 p-1 bg-raised fg-text border-accent focus:border-focus focus:inverse disabled:dim disabled:fg-muted",
  "ui-menu":
    "col p-1 bg-surface fg-text border-border focus:border-focus focus:inverse hover:border-focus hover:inverse active:bg-selection active:border-focus active:inverse active:underline disabled:dim disabled:fg-muted",
  "ui-table":
    "col bg-surface fg-text border-border focus:border-focus focus:inverse hover:border-focus hover:inverse selected:bg-selection selected:inverse active:bg-selection active:border-focus active:inverse active:underline",
  "ui-status": "row gap-1 p-1 bg-surface fg-text border-border",
  "ui-error":
    "col gap-1 p-1 bg-surface fg-danger border-danger bold disabled:dim disabled:fg-muted",
  "ui-loading":
    "col gap-1 p-1 bg-surface fg-accent border-accent dim disabled:dim disabled:inverse disabled:fg-muted",
  "ui-disabled": "dim fg-muted",
  "ui-button":
    "row p-1 fg-text bg-surface border-border focus:bg-focus focus:inverse focus:fg-text selected:bg-selection selected:inverse hover:border-focus hover:inverse active:bg-selection active:border-focus active:inverse active:underline disabled:dim disabled:fg-muted",
  "ui-input":
    "p-1 fg-text bg-surface border-border focus:border-focus focus:inverse hover:border-focus hover:inverse active:bg-selection active:border-focus active:inverse active:underline disabled:dim disabled:fg-muted",
  "ui-radio":
    "row p-1 fg-text bg-surface border-border focus:bg-focus focus:inverse selected:bg-selection selected:inverse hover:border-focus hover:inverse active:bg-selection active:border-focus active:inverse active:underline disabled:dim disabled:fg-muted",
  "ui-checkbox":
    "row p-1 fg-text bg-surface border-border focus:bg-focus focus:inverse selected:bg-selection selected:inverse hover:border-focus hover:inverse active:bg-selection active:border-focus active:inverse active:underline disabled:dim disabled:fg-muted",
  "ui-switch":
    "row p-1 fg-text bg-surface border-border focus:bg-focus focus:inverse selected:bg-selection selected:inverse hover:border-focus hover:inverse active:bg-selection active:border-focus active:inverse active:underline disabled:dim disabled:fg-muted",
  "ui-status-empty": "col gap-1 p-1 fg-text bg-surface border-border",
  "ui-status-loading": "col gap-1 p-1 fg-text bg-surface border-accent",
  "ui-status-failure": "col gap-1 p-1 fg-text bg-surface border-danger",
});

/**
 * Theme recipes expose the same visual contract to third-party components
 * that use `style.recipe` instead of the catalogue primitives.
 */
export const UI_THEME_RECIPES: Readonly<Record<UIThemeRecipeName, StyleRecipe>> = deepFreeze({
  "ui-surface": {
    base: {
      layout: { direction: "column", padding: 1 },
      paint: { foreground: "text", background: "surface" },
    },
    variants: [
      {
        name: "disabled",
        when: { state: { disabled: true } },
        style: { paint: { foreground: "muted", emphasis: ["dim"] } },
      },
    ],
  },
  "ui-panel": {
    base: {
      layout: { direction: "column", gap: 1, padding: 1 },
      paint: { foreground: "text", background: "surface", border: "border" },
    },
    variants: [
      {
        name: "disabled",
        when: { state: { disabled: true } },
        style: { paint: { foreground: "muted", emphasis: ["dim"] } },
      },
    ],
  },
  "ui-dialog": {
    base: {
      layout: { direction: "column", gap: 1, padding: 1 },
      paint: { foreground: "text", background: "raised", border: "accent" },
    },
    variants: [
      {
        name: "focus",
        when: { state: { focus: true } },
        style: { paint: { border: "focus", emphasis: ["inverse"] } },
      },
      {
        name: "disabled",
        when: { state: { disabled: true } },
        style: { paint: { foreground: "muted", emphasis: ["dim"] } },
      },
    ],
  },
  "ui-menu": {
    base: {
      layout: { direction: "column", padding: 1 },
      paint: { foreground: "text", background: "surface", border: "border" },
    },
    variants: [
      {
        name: "focus",
        when: { state: { focus: true } },
        style: { paint: { border: "focus", emphasis: ["inverse"] } },
      },
      {
        name: "hover",
        when: { state: { hover: true } },
        style: { paint: { border: "focus", emphasis: ["inverse"] } },
      },
      {
        name: "active",
        when: { state: { active: true } },
        style: {
          paint: { background: "selection", border: "focus", emphasis: ["inverse", "underline"] },
        },
      },
      {
        name: "selected",
        when: { state: { selected: true } },
        style: { paint: { background: "selection", emphasis: ["inverse"] } },
      },
      {
        name: "disabled",
        when: { state: { disabled: true } },
        style: { paint: { foreground: "muted", emphasis: ["dim"] } },
      },
    ],
  },
  "ui-table": {
    base: {
      layout: { direction: "column", padding: 1 },
      paint: { foreground: "text", background: "surface", border: "border" },
    },
    variants: [
      {
        name: "focus",
        when: { state: { focus: true } },
        style: { paint: { border: "focus", emphasis: ["inverse"] } },
      },
      {
        name: "hover",
        when: { state: { hover: true } },
        style: { paint: { border: "focus", emphasis: ["inverse"] } },
      },
      {
        name: "selected",
        when: { state: { selected: true } },
        style: { paint: { background: "selection", emphasis: ["inverse"] } },
      },
      {
        name: "active",
        when: { state: { active: true } },
        style: {
          paint: { background: "selection", border: "focus", emphasis: ["inverse", "underline"] },
        },
      },
      {
        name: "disabled",
        when: { state: { disabled: true } },
        style: { paint: { foreground: "muted", emphasis: ["dim"] } },
      },
    ],
  },
  "ui-status": {
    base: {
      layout: { direction: "row", gap: 1, padding: 1 },
      paint: { foreground: "text", background: "surface", border: "border" },
    },
  },
  "ui-error": {
    base: {
      layout: { direction: "column", gap: 1, padding: 1 },
      paint: { foreground: "danger", background: "surface", border: "danger", emphasis: ["bold"] },
    },
    variants: [
      {
        name: "disabled",
        when: { state: { disabled: true } },
        style: { paint: { foreground: "muted", emphasis: ["dim"] } },
      },
    ],
  },
  "ui-loading": {
    base: {
      layout: { direction: "column", gap: 1, padding: 1 },
      paint: { foreground: "accent", background: "surface", border: "accent", emphasis: ["dim"] },
    },
    variants: [
      {
        name: "disabled",
        when: { state: { disabled: true } },
        style: { paint: { foreground: "muted", emphasis: ["dim", "inverse"] } },
      },
    ],
  },
  "ui-disabled": {
    base: { paint: { foreground: "muted", emphasis: ["dim"] } },
  },
  "ui-button": {
    base: {
      layout: { direction: "row", padding: 1 },
      paint: { foreground: "text", background: "surface", border: "border" },
    },
    variants: [
      {
        name: "focus",
        when: { state: { focus: true } },
        style: { paint: { background: "focus", emphasis: ["inverse"], foreground: "text" } },
      },
      {
        name: "hover",
        when: { state: { hover: true } },
        style: { paint: { border: "focus", emphasis: ["inverse"] } },
      },
      {
        name: "selected",
        when: { state: { selected: true } },
        style: { paint: { background: "selection", emphasis: ["inverse"] } },
      },
      {
        name: "active",
        when: { state: { active: true } },
        style: {
          paint: { background: "selection", border: "focus", emphasis: ["inverse", "underline"] },
        },
      },
      {
        name: "disabled",
        when: { state: { disabled: true } },
        style: { paint: { emphasis: ["dim"], foreground: "muted" } },
      },
    ],
  },
  "ui-input": {
    base: {
      layout: { padding: 1 },
      paint: { foreground: "text", background: "surface", border: "border" },
    },
    variants: [
      {
        name: "focus",
        when: { state: { focus: true } },
        style: { paint: { border: "focus", emphasis: ["inverse"] } },
      },
      {
        name: "hover",
        when: { state: { hover: true } },
        style: { paint: { border: "focus", emphasis: ["inverse"] } },
      },
      {
        name: "active",
        when: { state: { active: true } },
        style: {
          paint: { background: "selection", border: "focus", emphasis: ["inverse", "underline"] },
        },
      },
      {
        name: "disabled",
        when: { state: { disabled: true } },
        style: { paint: { emphasis: ["dim"], foreground: "muted" } },
      },
    ],
  },
  "ui-radio": {
    base: {
      layout: { direction: "row", padding: 1 },
      paint: { foreground: "text", background: "surface", border: "border" },
    },
    variants: [
      {
        name: "focus",
        when: { state: { focus: true } },
        style: { paint: { background: "focus", emphasis: ["inverse"] } },
      },
      {
        name: "hover",
        when: { state: { hover: true } },
        style: { paint: { border: "focus", emphasis: ["inverse"] } },
      },
      {
        name: "selected",
        when: { state: { selected: true } },
        style: { paint: { background: "selection", emphasis: ["inverse"] } },
      },
      {
        name: "active",
        when: { state: { active: true } },
        style: {
          paint: { background: "selection", border: "focus", emphasis: ["inverse", "underline"] },
        },
      },
      {
        name: "disabled",
        when: { state: { disabled: true } },
        style: { paint: { foreground: "muted", emphasis: ["dim"] } },
      },
    ],
  },
  "ui-checkbox": {
    base: {
      layout: { direction: "row", padding: 1 },
      paint: { foreground: "text", background: "surface", border: "border" },
    },
    variants: [
      {
        name: "focus",
        when: { state: { focus: true } },
        style: { paint: { background: "focus", emphasis: ["inverse"] } },
      },
      {
        name: "hover",
        when: { state: { hover: true } },
        style: { paint: { border: "focus", emphasis: ["inverse"] } },
      },
      {
        name: "selected",
        when: { state: { selected: true } },
        style: { paint: { background: "selection", emphasis: ["inverse"] } },
      },
      {
        name: "active",
        when: { state: { active: true } },
        style: {
          paint: { background: "selection", border: "focus", emphasis: ["inverse", "underline"] },
        },
      },
      {
        name: "disabled",
        when: { state: { disabled: true } },
        style: { paint: { foreground: "muted", emphasis: ["dim"] } },
      },
    ],
  },
  "ui-switch": {
    base: {
      layout: { direction: "row", padding: 1 },
      paint: { foreground: "text", background: "surface", border: "border" },
    },
    variants: [
      {
        name: "focus",
        when: { state: { focus: true } },
        style: { paint: { background: "focus", emphasis: ["inverse"] } },
      },
      {
        name: "hover",
        when: { state: { hover: true } },
        style: { paint: { border: "focus", emphasis: ["inverse"] } },
      },
      {
        name: "selected",
        when: { state: { selected: true } },
        style: { paint: { background: "selection", emphasis: ["inverse"] } },
      },
      {
        name: "active",
        when: { state: { active: true } },
        style: {
          paint: { background: "selection", border: "focus", emphasis: ["inverse", "underline"] },
        },
      },
      {
        name: "disabled",
        when: { state: { disabled: true } },
        style: { paint: { foreground: "muted", emphasis: ["dim"] } },
      },
    ],
  },
  "ui-status-empty": {
    base: {
      layout: { direction: "column", gap: 1, padding: 1 },
      paint: { foreground: "text", background: "surface", border: "border" },
    },
  },
  "ui-status-loading": {
    base: {
      layout: { direction: "column", gap: 1, padding: 1 },
      paint: { foreground: "text", background: "surface", border: "accent" },
    },
  },
  "ui-status-failure": {
    base: {
      layout: { direction: "column", gap: 1, padding: 1 },
      paint: { foreground: "text", background: "surface", border: "danger" },
    },
  },
});

/** The state axes understood by all catalogue recipe inspectors. */
const UI_THEME_STATE_KEYS = [
  "focus",
  "focusWithin",
  "hover",
  "selected",
  "active",
  "disabled",
] as const satisfies readonly Exclude<UIThemeVisualState, "base">[];

/** Shared glyph policy: semantic names first, with an explicit ASCII escape hatch. */
export const UI_THEME_GLYPH_POLICY: UIThemeGlyphPolicy = Object.freeze({
  profile: "environment",
  asciiFallback: true,
  semantic: true,
});

/** Semantic typography roles used by the catalogue's visual contracts. */
export const UI_THEME_TYPOGRAPHY: Readonly<Record<UIThemeTypographyRole, UIThemeTypographyPolicy>> =
  deepFreeze({
    body: { foregroundToken: "text", emphasis: [] },
    control: { foregroundToken: "text", emphasis: [] },
    heading: { foregroundToken: "heading", emphasis: ["bold"] },
    loading: { foregroundToken: "accent", emphasis: ["dim"] },
    muted: { foregroundToken: "muted", emphasis: ["dim"] },
    status: { foregroundToken: "text", emphasis: [] },
  });

/**
 * One frozen map joins the class-name and recipe paths. Consumers can inspect
 * the same state, typography, and glyph contract that catalogue components use.
 */
export const UI_THEME_RECIPE_CONTRACTS: Readonly<Record<UIThemeRecipeName, UIThemeRecipeContract>> =
  deepFreeze({
    "ui-surface": createUIThemeRecipeContract("ui-surface"),
    "ui-panel": createUIThemeRecipeContract("ui-panel"),
    "ui-dialog": createUIThemeRecipeContract("ui-dialog"),
    "ui-menu": createUIThemeRecipeContract("ui-menu"),
    "ui-table": createUIThemeRecipeContract("ui-table"),
    "ui-status": createUIThemeRecipeContract("ui-status"),
    "ui-error": createUIThemeRecipeContract("ui-error"),
    "ui-loading": createUIThemeRecipeContract("ui-loading"),
    "ui-disabled": createUIThemeRecipeContract("ui-disabled"),
    "ui-button": createUIThemeRecipeContract("ui-button"),
    "ui-input": createUIThemeRecipeContract("ui-input"),
    "ui-radio": createUIThemeRecipeContract("ui-radio"),
    "ui-checkbox": createUIThemeRecipeContract("ui-checkbox"),
    "ui-switch": createUIThemeRecipeContract("ui-switch"),
    "ui-status-empty": createUIThemeRecipeContract("ui-status-empty"),
    "ui-status-loading": createUIThemeRecipeContract("ui-status-loading"),
    "ui-status-failure": createUIThemeRecipeContract("ui-status-failure"),
  });

/** Return the immutable visual contract for one built-in recipe. */
export function getUIThemeRecipeContract(name: UIThemeRecipeName): UIThemeRecipeContract {
  return UI_THEME_RECIPE_CONTRACTS[name];
}

/**
 * Compose a catalogue class name while explicitly allowing callers to opt out
 * of catalogue paint. A caller-supplied source class remains available in
 * either mode, so layout or interaction utilities can be kept independently.
 */
export function uiThemeClassName(
  name: UIThemeRecipeName,
  options: UIThemeClassNameOptions = {},
): ComposedClassName | undefined {
  return mergeUIClassName(
    options.paint === false ? undefined : UI_THEME_CLASS_NAMES[name],
    options.source,
  );
}

/** Resolve a semantic catalogue glyph using an explicit or environment profile. */
export function resolveUIThemeGlyph(
  theme: StyleTheme,
  name: UIThemeGlyphName,
  options: Readonly<{
    readonly profile?: UIThemeGlyphProfile;
    readonly environment?: Pick<StyleEnvironment, "ascii">;
  }> = {},
): string | undefined {
  const glyph = theme.glyphs[name];
  if (glyph === undefined) return undefined;
  const profile = options.profile ?? (options.environment?.ascii === true ? "ascii" : "unicode");
  return profile === "ascii" ? glyph.ascii : glyph.unicode;
}

/** Compile one recipe and expose its deterministic contrast/readability result. */
export function inspectUIThemeRecipe(
  theme: StyleTheme,
  name: UIThemeRecipeName,
  options: UIThemeRecipeInspectionOptions = {},
): UIThemeRecipeInspectionResult {
  const compilation = compileStyle({
    theme: withUIThemeGlyphs(theme),
    recipe: name,
    ...(options.state === undefined ? {} : { state: options.state }),
    ...(options.environment === undefined ? {} : { environment: options.environment }),
  });
  if (!compilation.ok) return compilation;
  const paint = compilation.value.ir.paint;
  const contrast = assessStyleContrast(
    paint.foreground,
    paint.background,
    options.minimumContrastRatio,
  );
  return contractSuccess(
    Object.freeze({
      contract: UI_THEME_RECIPE_CONTRACTS[name],
      compilation: compilation.value,
      contrast,
    }),
  );
}

function recipeVisualStates(recipe: StyleRecipe): readonly UIThemeVisualState[] {
  const states: UIThemeVisualState[] = ["base"];
  for (const variant of [...(recipe.variants ?? []), ...(recipe.compoundVariants ?? [])]) {
    for (const state of UI_THEME_STATE_KEYS) {
      if (variant.when.state?.[state] === true && !states.includes(state)) states.push(state);
    }
  }
  return Object.freeze(states);
}

function typographyRole(name: UIThemeRecipeName): UIThemeTypographyRole {
  if (name === "ui-disabled") return "muted";
  if (name === "ui-loading") return "loading";
  if (name === "ui-error") return "status";
  if (
    name === "ui-button" ||
    name === "ui-input" ||
    name === "ui-radio" ||
    name === "ui-checkbox" ||
    name === "ui-switch"
  ) {
    return "control";
  }
  return "body";
}

function createUIThemeRecipeContract(name: UIThemeRecipeName): UIThemeRecipeContract {
  return {
    name,
    className: UI_THEME_CLASS_NAMES[name],
    recipe: UI_THEME_RECIPES[name],
    states: recipeVisualStates(UI_THEME_RECIPES[name]),
    typography: typographyRole(name),
    glyph: UI_THEME_GLYPH_POLICY,
  };
}

/** Compose a catalogue default with caller-owned Tailwind-like utilities. */
export function mergeUIClassName(
  defaults: string | undefined,
  source: string | undefined,
): ComposedClassName | undefined;
export function mergeUIClassName(
  defaults: string | undefined,
  source: string | undefined,
): unknown {
  const defaultValue = defaults?.trim() ?? "";
  const sourceValue = source?.trim() ?? "";
  if (defaultValue.length === 0) {
    if (sourceValue.length === 0) return undefined;
    return sourceValue;
  }
  if (sourceValue.length === 0) return defaultValue;
  return [defaultValue, sourceValue].join(" ");
}

/** Keep interactive state cues without inheriting a recipe's fixed geometry. */
export function uiThemeStateClassName(name: UIThemeRecipeName): string | undefined {
  return joinThemeUtilities(name, (utility) => utility.includes(":"));
}

/** Keep recipe paint while letting collection layout stay cell-size aware. */
export interface UIThemePaintClassNameOptions {
  readonly background?: boolean;
}

export function uiThemePaintClassName(
  name: UIThemeRecipeName,
  options: UIThemePaintClassNameOptions = {},
): string | undefined {
  return joinThemeUtilities(
    name,
    (utility) =>
      utility.includes(":") ||
      /^(?:fg-|bg-|border-)/u.test(utility) ||
      /^(?:bold|dim|italic|underline)$/u.test(utility),
    options.background !== false,
  );
}

function joinThemeUtilities(
  name: UIThemeRecipeName,
  include: (utility: string) => boolean,
  includeBackground = true,
): string | undefined {
  const utilities = UI_THEME_CLASS_NAMES[name]
    .split(" ")
    .filter((utility) => include(utility) && (includeBackground || !utility.startsWith("bg-")))
    .join(" ");
  return utilities.length === 0 ? undefined : utilities;
}

/**
 * The UI library's semantic glyph additions.  The core renderer owns profile
 * resolution; this package only declares the visual roles and their fallbacks.
 */
export const UI_THEME_GLYPHS: Readonly<Record<UIThemeGlyphName, ThemeGlyph>> = Object.freeze({
  border: Object.freeze({ unicode: "─", ascii: "-" }),
  selection: Object.freeze({ unicode: "▸", ascii: ">" }),
});

/** Return a theme with the UI roles available to core's glyph resolver. */
export function withUIThemeGlyphs(theme: StyleTheme): StyleTheme {
  return Object.freeze({
    ...theme,
    glyphs: Object.freeze({ ...UI_THEME_GLYPHS, ...theme.glyphs }),
    recipes: Object.freeze({ ...UI_THEME_RECIPES, ...theme.recipes }),
  });
}

/** Small first-party palettes for checking the same semantic scene in context. */
export type UIThemePresetName = "dark" | "light" | "high-contrast" | "distinctive";

export const UI_THEME_PRESETS: Readonly<Record<UIThemePresetName, StyleTheme>> = deepFreeze({
  dark: createUIThemePreset("sytui-dark", "dark", {
    canvas: "truecolor:090b10",
    surface: "truecolor:121722",
    raised: "truecolor:1f2a3d",
    text: "truecolor:f4f7fb",
    muted: "truecolor:9ca8bb",
    heading: "truecolor:ffffff",
    brand: "truecolor:56d6c9",
    focus: "truecolor:6f5700",
    selection: "truecolor:2456c7",
    border: "truecolor:4b5b75",
    success: "truecolor:57d88a",
    warning: "truecolor:ffd166",
    danger: "truecolor:ff6b7a",
  }),
  light: createUIThemePreset("sytui-light", "light", {
    canvas: "truecolor:f8fafc",
    surface: "truecolor:ffffff",
    raised: "truecolor:e2e8f0",
    text: "truecolor:0f172a",
    muted: "truecolor:475569",
    heading: "truecolor:020617",
    brand: "truecolor:0369a1",
    focus: "truecolor:c4b5fd",
    selection: "truecolor:bae6fd",
    border: "truecolor:64748b",
    success: "truecolor:15803d",
    warning: "truecolor:a16207",
    danger: "truecolor:b91c1c",
  }),
  "high-contrast": createUIThemePreset(
    "sytui-high-contrast",
    "dark",
    {
      canvas: "truecolor:000000",
      surface: "truecolor:000000",
      raised: "truecolor:1a1a1a",
      text: "truecolor:ffffff",
      muted: "truecolor:f0f0f0",
      heading: "truecolor:ffffff",
      brand: "truecolor:00ffff",
      focus: "truecolor:005f87",
      selection: "truecolor:005f87",
      border: "truecolor:ffffff",
      success: "truecolor:00ff00",
      warning: "truecolor:ffff00",
      danger: "truecolor:ff4040",
    },
    {
      border: { unicode: "━", ascii: "=" },
      selection: { unicode: "▶", ascii: ">" },
    },
  ),
  distinctive: createUIThemePreset(
    "sytui-distinctive",
    "dark",
    {
      canvas: "truecolor:100b1e",
      surface: "truecolor:1d1235",
      raised: "truecolor:2e1c52",
      text: "truecolor:f5efff",
      muted: "truecolor:c1aedb",
      heading: "truecolor:fff4cc",
      brand: "truecolor:ff6b9e",
      focus: "truecolor:0b6f65",
      selection: "truecolor:6f4bd8",
      border: "truecolor:b797ff",
      success: "truecolor:64e572",
      warning: "truecolor:ffd166",
      danger: "truecolor:ff6b81",
    },
    {
      border: { unicode: "╱", ascii: "/" },
      selection: { unicode: "◆", ascii: "*" },
    },
  ),
});

/** Stable iteration order for theme choosers and deterministic captures. */
export const UI_THEME_PRESET_NAMES: readonly UIThemePresetName[] = Object.freeze([
  "dark",
  "light",
  "high-contrast",
  "distinctive",
]);

function createUIThemePreset(
  id: string,
  mode: "dark" | "light",
  tokens: Readonly<Record<string, string>>,
  glyphs: Readonly<Record<string, ThemeGlyph>> = {},
): StyleTheme {
  return withUIThemeGlyphs({
    ...DEFAULT_THEME,
    id,
    mode,
    colorDepth: "truecolor",
    branches: undefined,
    tokens: { ...DEFAULT_THEME.tokens, ...tokens },
    tokenAliases: { accent: "brand" },
    utilityAliases: {
      card: "col gap-1 p-1 bg-surface border-border",
      "focus-card": "focus:border-focus focus:inverse",
    },
    glyphs,
  });
}

/** Freeze catalogue data recursively so inspection cannot observe mutable state. */
function deepFreeze<T>(value: T): T {
  if (typeof value !== "object" || value === null || Object.isFrozen(value)) return value;
  for (const key of Object.keys(value)) {
    deepFreeze(Reflect.get(value, key));
  }
  return Object.freeze(value);
}
