import type { ResolvedTheme, StyleAttribute } from "./style.ts";
import type { MutableStyle } from "./style-utilities.ts";
import { StyleInputError } from "./style-validation.ts";
import { boundedUtilityNumber } from "./style-utility-values.ts";
import { applyPaintUtility, validatePaintUtility } from "./style-utility-paint.ts";

const EMPHASIS_UTILITIES: Readonly<Record<string, StyleAttribute>> = Object.freeze({
  bold: "bold",
  italic: "italic",
  underline: "underline",
});

const SUPPORTED_UTILITIES = new Set([
  "bold",
  "font-bold",
  "font-normal",
  "glyph-profile-ascii",
  "glyph-profile-unicode",
  "italic",
  "not-italic",
  "no-underline",
  "truncate",
  "underline",
]);

const UNSUPPORTED_TEXT_UTILITIES = new Set([
  "capitalize",
  "lowercase",
  "normal-case",
  "text-balance",
  "text-center",
  "text-clip",
  "text-ellipsis",
  "text-end",
  "text-justify",
  "text-left",
  "text-nowrap",
  "text-pretty",
  "text-right",
  "text-start",
  "text-wrap",
  "uppercase",
]);

const UNSUPPORTED_EXACT_UTILITIES = new Set([
  "align",
  "antialiased",
  "columns",
  "content",
  "diagonal-fractions",
  "glyph-profile",
  "hyphens",
  "indent",
  "line-clamp",
  "line-through",
  "list",
  "lining-nums",
  "normal-nums",
  "oldstyle-nums",
  "ordinal",
  "overline",
  "proportional-nums",
  "slashed-zero",
  "stacked-fractions",
  "subpixel-antialiased",
  "tabular-nums",
  "text-opacity",
  "text-shadow-initial",
  "unicode-width",
]);

const UNSUPPORTED_PREFIXES = [
  "align-",
  "break-",
  "column-",
  "columns-",
  "content-",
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
export function validateTypographyUtility(utility: string, _theme: ResolvedTheme): boolean {
  if (SUPPORTED_UTILITIES.has(utility)) return true;
  if (UNSUPPORTED_TEXT_UTILITIES.has(utility)) return true;
  if (isTextSizeUtility(utility)) return true;
  if (UNSUPPORTED_EXACT_UTILITIES.has(utility)) return true;
  if (utility === "text-opacity") return true;
  if (utility.startsWith("tab-") && /^\d+$/u.test(utility.slice("tab-".length))) {
    boundedUtilityNumber(utility.slice("tab-".length), "tab size");
    return true;
  }
  if (UNSUPPORTED_PREFIXES.some((prefix) => utility.startsWith(prefix))) return true;
  if (utility.startsWith("text-")) return validatePaintUtility(utility, _theme);
  return false;
}

/** Apply the terminal-safe subset and reject browser-only typography explicitly. */
export function applyTypographyUtility(target: MutableStyle, utility: string): boolean {
  const attribute = EMPHASIS_UTILITIES[utility];
  if (attribute !== undefined) {
    addAttribute(target.paint.emphasis, attribute);
    return true;
  }
  if (utility === "font-bold") {
    addAttribute(target.paint.emphasis, "bold");
    return true;
  }
  if (utility === "font-normal") {
    removeAttribute(target.paint.emphasis, "bold");
    return true;
  }
  if (utility === "not-italic") {
    removeAttribute(target.paint.emphasis, "italic");
    return true;
  }
  if (utility === "no-underline") {
    removeAttribute(target.paint.emphasis, "underline");
    return true;
  }
  if (utility === "truncate") {
    target.paint.truncate = true;
    target.layout.overflow = "clip";
    target.layout.overflowX = undefined;
    target.layout.overflowY = undefined;
    return true;
  }
  if (utility === "glyph-profile-ascii" || utility === "glyph-profile-unicode") {
    target.glyphProfile = utility === "glyph-profile-ascii" ? "ascii" : "unicode";
    return true;
  }
  if (utility.startsWith("text-")) {
    if (isTypographyUtility(utility)) unsupportedTypography(utility);
    return applyPaintUtility(target, utility);
  }
  if (isTypographyUtility(utility)) {
    unsupportedTypography(utility);
  }
  return false;
}

function isTypographyUtility(utility: string): boolean {
  return (
    SUPPORTED_UTILITIES.has(utility) ||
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
  throw new StyleInputError(
    "SYTUI_REQUIRED_FEATURE_UNAVAILABLE",
    "a terminal-cell typography utility with a supported fallback",
    utility,
    "replace the browser typography utility with terminal text, emphasis, color, or truncation semantics",
  );
}

function addAttribute(attributes: StyleAttribute[], attribute: StyleAttribute): void {
  if (!attributes.includes(attribute)) attributes.push(attribute);
}

function removeAttribute(attributes: StyleAttribute[], attribute: StyleAttribute): void {
  const index = attributes.indexOf(attribute);
  if (index >= 0) attributes.splice(index, 1);
}
