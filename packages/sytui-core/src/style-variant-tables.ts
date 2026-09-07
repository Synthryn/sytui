import type { StyleVariantKind } from "./style-variants.ts";

/** The bounded responsive breakpoints used when a viewport is available. */
export const DEFAULT_STYLE_BREAKPOINTS: Readonly<Record<string, number>> = Object.freeze({
  sm: 640,
  md: 768,
  lg: 1024,
  xl: 1280,
  "2xl": 1536,
});

export const STATE_VARIANTS = new Set([
  "hover",
  "focus",
  "focus-visible",
  "focus-within",
  "active",
  "selected",
  "visited",
  "target",
  "first",
  "last",
  "only",
  "odd",
  "even",
  "first-of-type",
  "last-of-type",
  "only-of-type",
  "empty",
  "disabled",
  "enabled",
  "checked",
  "indeterminate",
  "default",
  "required",
  "valid",
  "invalid",
  "in-range",
  "out-of-range",
  "placeholder-shown",
  "autofill",
  "read-only",
  "open",
]);

export const SIMPLE_VARIANT_KINDS = new Map<string, StyleVariantKind>([
  ["dark", "dark"],
  ["rtl", "direction"],
  ["ltr", "direction"],
  ["motion-safe", "motion"],
  ["motion-reduce", "motion"],
  ["reduced-motion", "motion"],
  ["mono", "capability"],
  ["ansi16", "capability"],
  ["ansi256", "capability"],
  ["truecolor", "capability"],
  ["mouse", "capability"],
]);

/** Browser pseudo-elements remain syntax-valid but have no cell runtime route. */
export const PSEUDO_VARIANT_REASONS: Readonly<Record<string, string>> = Object.freeze({
  before: "browser generated content and counters are unavailable",
  after: "browser generated content and counters are unavailable",
  placeholder: "browser placeholder pseudo-element semantics are unavailable",
  marker: "browser list-marker pseudo-element semantics are unavailable",
  file: "browser file-selector-button pseudo-element semantics are unavailable",
  selection: "browser selection pseudo-element semantics are unavailable",
  "first-letter": "browser first-letter pseudo-element semantics are unavailable",
  "first-line": "browser first-line pseudo-element semantics are unavailable",
  backdrop: "browser backdrop pseudo-element semantics are unavailable",
});

export const PSEUDO_VARIANTS = new Set(Object.keys(PSEUDO_VARIANT_REASONS));
