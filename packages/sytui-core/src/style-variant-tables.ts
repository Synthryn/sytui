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
