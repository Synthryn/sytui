// Tokens the compiler lowers to typed rich paint, and the routes the mapping records for them.
// Authored typography keeps weight, family and display size as typed PaintIR; cells degrade
// weight >= 600 to bold and draw family and size at 1x in the reserved box. `font` and `text`
// are the utility namespaces whose canonical concrete value is font-black and text-2xl.
export const AUTHORED_TYPOGRAPHY_PROPERTIES = Object.freeze({
  font: "font-weight",
  "font-thin": "font-weight",
  "font-extralight": "font-weight",
  "font-light": "font-weight",
  "font-medium": "font-weight",
  "font-semibold": "font-weight",
  "font-extrabold": "font-weight",
  "font-black": "font-weight",
  "font-mono": "font-family",
  text: "font-size",
  "text-2xl": "font-size",
  "text-3xl": "font-size",
  "text-4xl": "font-size",
  "text-5xl": "font-size",
  "text-6xl": "font-size",
  "text-7xl": "font-size",
  "text-8xl": "font-size",
  "text-9xl": "font-size",
});

/** Typed rich paint that keeps an explicit, documented cell fallback. */
export const RICH_PAINT_WITH_CELL_FALLBACK = Object.freeze({
  classification: "approximated-cell-fallback",
  route: Object.freeze({
    cell: "cell-fallback",
    rich: "paintir",
    reason: "The typed PaintIR intent retains its explicit cell fallback.",
  }),
});

// Utilities whose initial value is the cell value: spelling them out is an exact no-op.
const DEFAULT_RICH_PAINT_TERMINAL_UTILITIES = Object.freeze({
  "font-normal": "font-weight",
  "font-sans": "font-family",
  "not-italic": "font-style",
  "text-xs": "font-size",
  "text-sm": "font-size",
  "text-base": "font-size",
  "text-lg": "font-size",
  "text-xl": "font-size",
  "basis-auto": "flex-basis",
  "shadow-none": "box-shadow",
});

export const CANONICAL_RADIUS_ENTRY =
  /^\.rounded(?: \/ \.rounded-\*|(?:-(?:t|r|b|l|s|e|tl|tr|br|bl|ss|se|ee|es))?-(?:none|sm|md|lg|xl|2xl|3xl|full|\d+))$/u;
/** Gradient shapes and opaque color stops the rich renderer draws. */
export const ADMITTED_GRADIENT_ENTRY =
  /^\.(?:bg-gradient-to-(?:t|tr|r|br|b|bl|l|tl)|(?:from|via|to)-(?:black|white|[a-z]+-\d+))$/u;
/** Shadow presets that lower to typed rich shadows. */
export const ADMITTED_SHADOW_ENTRY = /^\.shadow(?:-(?:2xs|xs|sm|md|lg|xl|2xl|inner|none))?$/u;

// These aliases are terminal utilities, not a claim that their full CSS
// property namespaces are executable. Classify only concrete supported tokens.
export const TERMINAL_UTILITY_PROPERTIES = Object.freeze({
  "flex-col": "flex-direction",
  "flex-row": "flex-direction",
  "font-bold": "font-weight",
  truncate: "text-overflow",
  underline: "text-decoration",
  italic: "font-style",
  ...DEFAULT_RICH_PAINT_TERMINAL_UTILITIES,
});

export const CANONICAL_UNSUPPORTED_COLOR_ENTRIES = new Set([
  ".bg-current",
  ".border-transparent",
  ".border-current",
  ".text-transparent",
  ".text-current",
]);

export const EXECUTABLE_TEXT_ALIGNMENT_UTILITIES = new Set([
  "text-center",
  "text-end",
  "text-left",
  "text-right",
  "text-start",
]);
