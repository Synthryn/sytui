import { SYTUI_CORE_REVISION, contractErrorContext, contractFailure } from "../spec/index.ts";

import type { ResolvedTheme, StyleAttribute } from "./style.ts";
import type { MutableStyle } from "./style-utilities.ts";
import { boundedUtilityNumber } from "./style-utility-values.ts";

const EMPHASIS_UTILITIES: Readonly<Record<string, StyleAttribute>> = Object.freeze({
  italic: "italic",
  underline: "underline",
});

/** Tailwind font-weight utilities on the CSS 100-900 scale; `bold` is the terminal alias. */
const FONT_WEIGHT_UTILITIES: Readonly<Record<string, number>> = Object.freeze({
  bold: 700,
  "font-thin": 100,
  "font-extralight": 200,
  "font-light": 300,
  "font-normal": 400,
  "font-medium": 500,
  "font-semibold": 600,
  "font-bold": 700,
  "font-extrabold": 800,
  "font-black": 900,
});

const FONT_FAMILY_UTILITIES: Readonly<Record<string, string>> = Object.freeze({
  "font-sans": "sans",
  "font-mono": "mono",
});

/**
 * Display font-size scale in whole terminal cells. Cells render every size at
 * 1x inside the reserved box, so layout is identical on cells and raster.
 */
const FONT_SIZE_UTILITIES: Readonly<Record<string, number>> = Object.freeze({
  "text-xs": 1,
  "text-sm": 1,
  "text-base": 1,
  "text-lg": 1,
  "text-xl": 1,
  "text-2xl": 2,
  "text-3xl": 3,
  "text-4xl": 4,
  "text-5xl": 5,
  "text-6xl": 6,
  "text-7xl": 7,
  "text-8xl": 8,
  "text-9xl": 9,
});

/** Cells have no weights between normal and bold: semibold and heavier render bold. */
const CELL_BOLD_WEIGHT = 600;

const TEXT_ALIGNMENT_UTILITIES: Readonly<Record<string, "start" | "center" | "end">> =
  Object.freeze({
    "text-left": "start",
    "text-start": "start",
    "text-center": "center",
    "text-right": "end",
    "text-end": "end",
  });

const SUPPORTED_UTILITIES = new Set([
  "glyph-profile-ascii",
  "glyph-profile-unicode",
  "italic",
  "not-italic",
  "truncate",
  "underline",
]);

const UNSUPPORTED_TEXT_UTILITIES = new Set([
  "capitalize",
  "lowercase",
  "normal-case",
  "text-balance",
  "text-clip",
  "text-ellipsis",
  "text-justify",
  "text-nowrap",
  "text-pretty",
  "text-wrap",
  "uppercase",
]);

const UNSUPPORTED_EXACT_UTILITIES = new Set([
  "align",
  "antialiased",
  "columns",
  "diagonal-fractions",
  "glyph-profile",
  "hyphens",
  "indent",
  "leading",
  "line-clamp",
  "line-through",
  "list",
  "lining-nums",
  "no-underline",
  "normal-nums",
  "oldstyle-nums",
  "ordinal",
  "overline",
  "proportional-nums",
  "slashed-zero",
  "stacked-fractions",
  "subpixel-antialiased",
  "tab",
  "tabular-nums",
  "text-opacity",
  "text-shadow-initial",
  "tracking",
  "unicode-width",
]);

const UNSUPPORTED_PREFIXES = [
  "align-",
  "break-",
  "column-",
  "columns-",
  "decoration-",
  "font-",
  "hyphens-",
  "indent-",
  "leading-",
  "line-clamp-",
  "list-",
  "page-break-",
  "tab-",
  "text-decoration-",
  "text-indent-",
  "text-opacity-",
  "text-shadow-",
  "text-transform-",
  "text-underline-offset-",
  "tracking-",
  "underline-offset-",
  "unicode-width-",
  "whitespace-",
  "wrap-",
  "text-wrap-",
];

/**
 * Return whether a utility belongs to typography rather than another family.
 * Color-bearing `text-*` utilities deliberately remain with the paint family.
 */
export function isTypographyTextUtility(utility: string): boolean {
  return (
    utility.startsWith("text-") &&
    (Object.hasOwn(TEXT_ALIGNMENT_UTILITIES, utility) ||
      Object.hasOwn(FONT_SIZE_UTILITIES, utility) ||
      isUnsupportedTypographyUtility(utility))
  );
}

export function validateTypographyUtility(utility: string, _theme: ResolvedTheme): boolean {
  if (SUPPORTED_UTILITIES.has(utility)) return true;
  if (isAuthoredTypographyUtility(utility)) return true;
  if (Object.hasOwn(TEXT_ALIGNMENT_UTILITIES, utility)) return true;
  if (utility.startsWith("text-")) {
    if (isUnsupportedTypographyUtility(utility)) unsupportedTypography(utility);
    return false;
  }
  if (utility.startsWith("tab-") && /^\d+$/u.test(utility.slice("tab-".length))) {
    boundedUtilityNumber(utility.slice("tab-".length), "tab size");
    unsupportedTypography(utility);
  }
  if (isUnsupportedTypographyUtility(utility)) unsupportedTypography(utility);
  return false;
}

/** Apply the terminal-safe subset and reject browser-only typography explicitly. */
export function applyTypographyUtility(target: MutableStyle, utility: string): boolean {
  const weight = FONT_WEIGHT_UTILITIES[utility];
  if (weight !== undefined) {
    target.paint.fontWeight = weight;
    removeAttribute(target.paint.emphasis, "bold");
    if (weight >= CELL_BOLD_WEIGHT) addAttribute(target.paint.emphasis, "bold");
    return true;
  }
  const family = FONT_FAMILY_UTILITIES[utility];
  if (family !== undefined) {
    target.paint.fontFamily = family;
    return true;
  }
  const size = FONT_SIZE_UTILITIES[utility];
  if (size !== undefined) {
    target.paint.fontSize = size;
    return true;
  }
  if (utility === "not-italic") {
    removeAttribute(target.paint.emphasis, "italic");
    return true;
  }
  const attribute = EMPHASIS_UTILITIES[utility];
  if (attribute !== undefined) {
    addAttribute(target.paint.emphasis, attribute);
    return true;
  }
  if (utility === "truncate") {
    target.paint.truncate = true;
    target.layout.overflow = "clip";
    target.layout.overflowX = undefined;
    target.layout.overflowY = undefined;
    return true;
  }
  const textAlignment = TEXT_ALIGNMENT_UTILITIES[utility];
  if (textAlignment !== undefined) {
    target.layout.textAlign = textAlignment;
    return true;
  }
  if (utility === "glyph-profile-ascii" || utility === "glyph-profile-unicode") {
    target.glyphProfile = utility === "glyph-profile-ascii" ? "ascii" : "unicode";
    return true;
  }
  if (utility.startsWith("text-")) {
    if (isUnsupportedTypographyUtility(utility)) unsupportedTypography(utility);
    return false;
  }
  if (isUnsupportedTypographyUtility(utility)) {
    unsupportedTypography(utility);
  }
  return false;
}

function isAuthoredTypographyUtility(utility: string): boolean {
  return (
    Object.hasOwn(FONT_WEIGHT_UTILITIES, utility) ||
    Object.hasOwn(FONT_FAMILY_UTILITIES, utility) ||
    Object.hasOwn(FONT_SIZE_UTILITIES, utility)
  );
}

function isUnsupportedTypographyUtility(utility: string): boolean {
  return (
    UNSUPPORTED_TEXT_UTILITIES.has(utility) ||
    isTextSizeUtility(utility) ||
    UNSUPPORTED_EXACT_UTILITIES.has(utility) ||
    UNSUPPORTED_PREFIXES.some((prefix) => utility.startsWith(prefix))
  );
}

function isTextSizeUtility(utility: string): boolean {
  return /^text-(?:xs|sm|base|lg|xl|\d+xl)$/u.test(utility);
}

function unsupportedTypography(utility: string): never {
  const result = contractFailure({
    class: "invalid-input",
    code: "SYTUI_STYLE_UNSUPPORTED_PROPERTY",
    context: contractErrorContext({
      contractId: "sytui.core",
      contractRevision: SYTUI_CORE_REVISION,
    }),
    expected: ["a supported terminal-cell typography or text utility"],
    operation: "boundary.parse",
    received: [utility],
    remedy:
      "replace the browser typography utility with terminal text, emphasis, color, or truncation semantics",
  });
  if (result.ok) throw new Error("typography utility rejection unexpectedly succeeded");
  throw Object.assign(new Error(`unsupported typography utility: ${utility}`), result.error);
}

function removeAttribute(attributes: StyleAttribute[], attribute: StyleAttribute): void {
  const index = attributes.indexOf(attribute);
  if (index >= 0) attributes.splice(index, 1);
}

function addAttribute(attributes: StyleAttribute[], attribute: StyleAttribute): void {
  if (!attributes.includes(attribute)) attributes.push(attribute);
}
