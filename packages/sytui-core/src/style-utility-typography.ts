import { SYTUI_CORE_REVISION, contractErrorContext, contractFailure } from "@sytui/spec";

import type { ResolvedTheme, StyleAttribute } from "./style.ts";
import type { MutableStyle } from "./style-utilities.ts";
import { boundedUtilityNumber } from "./style-utility-values.ts";

const EMPHASIS_UTILITIES: Readonly<Record<string, StyleAttribute>> = Object.freeze({
  bold: "bold",
  "font-bold": "bold",
  italic: "italic",
  underline: "underline",
});

const TEXT_ALIGNMENT_UTILITIES: Readonly<Record<string, "start" | "center" | "end">> =
  Object.freeze({
    "text-left": "start",
    "text-start": "start",
    "text-center": "center",
    "text-right": "end",
    "text-end": "end",
  });

const SUPPORTED_UTILITIES = new Set([
  "bold",
  "font-bold",
  "glyph-profile-ascii",
  "glyph-profile-unicode",
  "italic",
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
  "not-italic",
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
    (Object.hasOwn(TEXT_ALIGNMENT_UTILITIES, utility) || isUnsupportedTypographyUtility(utility))
  );
}

export function validateTypographyUtility(utility: string, _theme: ResolvedTheme): boolean {
  if (SUPPORTED_UTILITIES.has(utility)) return true;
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

function addAttribute(attributes: StyleAttribute[], attribute: StyleAttribute): void {
  if (!attributes.includes(attribute)) attributes.push(attribute);
}
