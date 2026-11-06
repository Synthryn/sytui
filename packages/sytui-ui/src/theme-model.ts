import { type StyleAttribute, type StyleRecipe, type ThemeGlyph } from "@sytui/core";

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
  "ui-panel":
    "col gap-1 p-1 bg-surface fg-text border-border rounded-lg disabled:dim disabled:fg-muted",
  "ui-dialog":
    "col gap-1 p-1 bg-raised fg-text border-accent rounded-xl shadow-xl focus:border-focus focus:inverse disabled:dim disabled:fg-muted",
  "ui-menu":
    "col p-1 bg-surface fg-text border-border rounded-lg shadow-lg focus:border-focus focus:inverse hover:border-focus hover:inverse active:bg-selection active:border-focus active:inverse active:underline disabled:dim disabled:fg-muted",
  "ui-table":
    "col bg-surface fg-text border-border focus:border-focus focus:inverse hover:border-focus hover:inverse selected:bg-selection selected:inverse active:bg-selection active:border-focus active:inverse active:underline",
  "ui-status": "row gap-1 p-1 bg-surface fg-text border-border rounded-md",
  "ui-error":
    "col p-1 bg-surface fg-danger border-danger rounded-lg bold disabled:dim disabled:fg-muted",
  "ui-loading":
    "col p-1 bg-surface fg-accent border-accent rounded-lg dim disabled:dim disabled:inverse disabled:fg-muted",
  "ui-disabled": "dim fg-muted",
  "ui-button":
    "row justify-center p-1 fg-text bg-surface border-border rounded-md focus:border-focus focus:inverse selected:bg-selection selected:inverse hover:border-focus hover:inverse active:bg-selection active:border-focus active:inverse active:underline disabled:dim disabled:fg-muted",
  "ui-input":
    "p-1 fg-text bg-surface border-border rounded-md focus:border-focus focus:inverse hover:border-focus hover:inverse active:bg-selection active:border-focus active:inverse active:underline disabled:dim disabled:fg-muted",
  "ui-radio":
    "row gap-1 p-0 fg-text focus:bg-selection focus:inverse selected:bg-selection selected:inverse hover:bg-raised hover:inverse active:bg-selection active:border-focus active:inverse active:underline disabled:dim disabled:fg-muted",
  "ui-checkbox":
    "row gap-1 p-0 fg-text focus:bg-selection focus:inverse selected:bg-selection selected:inverse hover:bg-raised hover:inverse active:bg-selection active:border-focus active:inverse active:underline disabled:dim disabled:fg-muted",
  "ui-switch":
    "row gap-1 p-0 fg-text focus:bg-selection focus:inverse selected:bg-selection selected:inverse hover:bg-raised hover:inverse active:bg-selection active:border-focus active:inverse active:underline disabled:dim disabled:fg-muted",
  "ui-status-empty": "col p-1 fg-text bg-surface border-border rounded-lg",
  "ui-status-loading": "col p-1 fg-text bg-surface border-accent rounded-lg",
  "ui-status-failure": "col p-1 fg-text bg-surface border-danger rounded-lg",
});

// Elevation shared with the shadow-lg and shadow-xl utilities.
const UI_SHADOW_LG = { offset: { x: 0, y: 8 }, blurRadius: 16, spread: 0, color: "#00000080" };
const UI_SHADOW_XL = { offset: { x: 0, y: 12 }, blurRadius: 24, spread: 0, color: "#0000008c" };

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
      paint: { foreground: "text", background: "surface", border: "border", radius: 8 },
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
      paint: {
        foreground: "text",
        background: "raised",
        border: "accent",
        radius: 12,
        shadow: UI_SHADOW_XL,
      },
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
      paint: {
        foreground: "text",
        background: "surface",
        border: "border",
        radius: 8,
        shadow: UI_SHADOW_LG,
      },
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
      paint: { foreground: "text", background: "surface", border: "border", radius: 6 },
    },
  },
  "ui-error": {
    base: {
      layout: { direction: "column", padding: 1 },
      paint: {
        foreground: "danger",
        background: "surface",
        border: "danger",
        radius: 8,
        emphasis: ["bold"],
      },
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
      layout: { direction: "column", padding: 1 },
      paint: {
        foreground: "accent",
        background: "surface",
        border: "accent",
        radius: 8,
        emphasis: ["dim"],
      },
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
      layout: { direction: "row", justify: "center", padding: 1 },
      paint: { foreground: "text", background: "surface", border: "border", radius: 6 },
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
        style: { paint: { emphasis: ["dim"], foreground: "muted" } },
      },
    ],
  },
  "ui-input": {
    base: {
      layout: { padding: 1 },
      paint: { foreground: "text", background: "surface", border: "border", radius: 6 },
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
      layout: { direction: "row", gap: 1, padding: 0 },
      paint: { foreground: "text" },
    },
    variants: [
      {
        name: "focus",
        when: { state: { focus: true } },
        style: { paint: { background: "selection", emphasis: ["inverse"] } },
      },
      {
        name: "hover",
        when: { state: { hover: true } },
        style: { paint: { background: "raised", emphasis: ["inverse"] } },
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
      layout: { direction: "row", gap: 1, padding: 0 },
      paint: { foreground: "text" },
    },
    variants: [
      {
        name: "focus",
        when: { state: { focus: true } },
        style: { paint: { background: "selection", emphasis: ["inverse"] } },
      },
      {
        name: "hover",
        when: { state: { hover: true } },
        style: { paint: { background: "raised", emphasis: ["inverse"] } },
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
      layout: { direction: "row", gap: 1, padding: 0 },
      paint: { foreground: "text" },
    },
    variants: [
      {
        name: "focus",
        when: { state: { focus: true } },
        style: { paint: { background: "selection", emphasis: ["inverse"] } },
      },
      {
        name: "hover",
        when: { state: { hover: true } },
        style: { paint: { background: "raised", emphasis: ["inverse"] } },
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
      layout: { direction: "column", padding: 1 },
      paint: { foreground: "text", background: "surface", border: "border", radius: 8 },
    },
  },
  "ui-status-loading": {
    base: {
      layout: { direction: "column", padding: 1 },
      paint: { foreground: "text", background: "surface", border: "accent", radius: 8 },
    },
  },
  "ui-status-failure": {
    base: {
      layout: { direction: "column", padding: 1 },
      paint: { foreground: "text", background: "surface", border: "danger", radius: 8 },
    },
  },
});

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
 * The UI library's semantic glyph additions.  The core renderer owns profile
 * resolution; this package only declares the visual roles and their fallbacks.
 */
export const UI_THEME_GLYPHS: Readonly<Record<UIThemeGlyphName, ThemeGlyph>> = Object.freeze({
  border: Object.freeze({ unicode: "─", ascii: "-" }),
  selection: Object.freeze({ unicode: "▸", ascii: ">" }),
});

/** Freeze catalogue data recursively so inspection cannot observe mutable state. */
export function deepFreeze<T>(value: T): T {
  if (typeof value !== "object" || value === null || Object.isFrozen(value)) return value;
  for (const key of Object.keys(value)) {
    deepFreeze(Reflect.get(value, key));
  }
  return Object.freeze(value);
}
