import type { OverflowValue } from "@sytui/spec";

import type { ResolvedTheme } from "./style.ts";
import type { MutableStyle } from "./style-utilities.ts";
import { invalid, unavailable } from "./style-validation.ts";
import { boundedUtilityNumber, utilityValue } from "./style-utility-values.ts";

/**
 * Tailwind's display/position namespaces do not have a DOM equivalent in the
 * retained cell renderer. Keep the vocabulary admitted by the compatibility
 * inventory, but fail closed instead of silently dropping those declarations.
 */
const DISPLAY_UTILITIES = new Set([
  "block",
  "hidden",
  "inline",
  "inline-block",
  "inline-flex",
  "inline-grid",
  "flex",
  "grid",
  "flow-root",
]);
const VISIBILITY_UTILITIES = new Set(["visible", "invisible", "sr-only", "not-sr-only"]);
const POSITION_UTILITIES = new Set(["static", "relative", "absolute", "fixed", "sticky"]);
const OBJECT_FIT_UTILITIES = new Set([
  "object-contain",
  "object-cover",
  "object-fill",
  "object-none",
  "object-scale-down",
]);
const OBJECT_POSITION_UTILITIES = new Set([
  "object-center",
  "object-bottom",
  "object-left",
  "object-left-bottom",
  "object-left-top",
  "object-right",
  "object-right-bottom",
  "object-right-top",
  "object-top",
]);
const INSET_NAMES = [
  "inset-x",
  "inset-y",
  "inset-s",
  "inset-e",
  "inset-bs",
  "inset-be",
  "inset",
  "top",
  "right",
  "bottom",
  "left",
] as const;
const OVERFLOW_VALUES = new Set<string>(["clip", "hidden", "scroll", "visible"]);

const UNSUPPORTED_DISPLAY = "terminal-cell display semantics";
const UNSUPPORTED_VISIBILITY = "terminal-cell visibility semantics";
const UNSUPPORTED_POSITION = "terminal-cell position semantics";
const UNSUPPORTED_INSET = "terminal-cell inset semantics";
const UNSUPPORTED_Z_INDEX = "terminal-cell z-index semantics";
const UNSUPPORTED_OVERFLOW_AXIS = "terminal-cell overflow-axis semantics";
const UNSUPPORTED_OVERFLOW_AUTO = "terminal-cell overflow-auto semantics";
const UNSUPPORTED_OBJECT = "terminal-cell object-fit/object-position semantics";
const UNSUPPORTED_ISOLATION = "terminal-cell isolation semantics";

/** Validate one [TW-11] display/position utility body. */
export function validateLayoutPositionUtility(utility: string, _theme?: ResolvedTheme): boolean {
  if (DISPLAY_UTILITIES.has(utility)) unavailable(UNSUPPORTED_DISPLAY);
  if (VISIBILITY_UTILITIES.has(utility)) unavailable(UNSUPPORTED_VISIBILITY);
  if (POSITION_UTILITIES.has(utility)) unavailable(UNSUPPORTED_POSITION);
  if (utility === "isolate" || utility === "isolation-auto") {
    unavailable(UNSUPPORTED_ISOLATION);
  }
  if (OBJECT_FIT_UTILITIES.has(utility) || OBJECT_POSITION_UTILITIES.has(utility)) {
    unavailable(UNSUPPORTED_OBJECT);
  }
  if (utility.startsWith("object-")) {
    const value = utilityValue(utility, "object");
    if (value !== undefined && value.length > 0) unavailable(UNSUPPORTED_OBJECT);
  }
  if (isZIndexUtility(utility)) {
    validateZIndexUtility(utility);
    unavailable(UNSUPPORTED_Z_INDEX);
  }
  const inset = parseInsetUtility(utility);
  if (inset !== undefined) {
    validatePositionValue(inset.value, `${inset.name} offset`);
    unavailable(UNSUPPORTED_INSET);
  }
  const overflow = parseOverflowUtility(utility);
  if (overflow !== undefined) {
    validateOverflowValue(overflow.value);
    if (overflow.axis !== null) unavailable(UNSUPPORTED_OVERFLOW_AXIS);
    if (overflow.value === "auto") unavailable(UNSUPPORTED_OVERFLOW_AUTO);
    return true;
  }
  return false;
}

/** Apply the exact cell route, or report the stable unsupported route. */
export function applyLayoutPositionUtility(target: MutableStyle, utility: string): boolean {
  const overflow = parseOverflowUtility(utility);
  if (overflow !== undefined) {
    validateOverflowValue(overflow.value);
    if (overflow.axis !== null) unavailable(UNSUPPORTED_OVERFLOW_AXIS);
    if (overflow.value === "auto") unavailable(UNSUPPORTED_OVERFLOW_AUTO);
    target.layout.overflow = overflow.value;
    target.layout.overflowX = undefined;
    target.layout.overflowY = undefined;
    return true;
  }
  // Keep direct family callers on the same fail-closed boundary as the
  // registry path, which validates utility bodies before applying them.
  if (isLayoutPositionUtility(utility)) {
    validateLayoutPositionUtility(utility);
  }
  return false;
}

function isLayoutPositionUtility(utility: string): boolean {
  return (
    DISPLAY_UTILITIES.has(utility) ||
    VISIBILITY_UTILITIES.has(utility) ||
    POSITION_UTILITIES.has(utility) ||
    utility === "isolate" ||
    utility === "isolation-auto" ||
    OBJECT_FIT_UTILITIES.has(utility) ||
    OBJECT_POSITION_UTILITIES.has(utility) ||
    (utility.startsWith("object-") && utilityValue(utility, "object") !== undefined) ||
    isZIndexUtility(utility) ||
    parseInsetUtility(utility) !== undefined ||
    parseOverflowUtility(utility) !== undefined
  );
}

function parseOverflowUtility(
  utility: string,
): { readonly axis: "x" | "y" | null; readonly value: string } | undefined {
  const axisMatch = /^overflow-([xy])-(.+)$/u.exec(utility);
  if (axisMatch !== null) {
    const axis = axisMatch[1];
    const value = axisMatch[2];
    if (axis !== "x" && axis !== "y") return undefined;
    if (value === undefined) return undefined;
    return { axis, value };
  }
  const value = utilityValue(utility, "overflow");
  return value === undefined ? undefined : { axis: null, value };
}

function validateOverflowValue(value: string): asserts value is OverflowValue | "auto" {
  if (value !== "auto" && !OVERFLOW_VALUES.has(value)) {
    invalid("auto, clip, hidden, scroll, or visible overflow", value);
  }
}

function isZIndexUtility(utility: string): boolean {
  return utility === "z-auto" || utility.startsWith("z-") || utility.startsWith("-z-");
}

function validateZIndexUtility(utility: string): void {
  if (utility === "z-auto") return;
  const value = utility.startsWith("-z-") ? utility.slice(3) : utility.slice(2);
  if (value.length === 0) invalid("a bounded z-index integer", value);
  boundedUtilityNumber(value, "z-index");
}

function parseInsetUtility(
  utility: string,
): { readonly name: (typeof INSET_NAMES)[number]; readonly value: string } | undefined {
  const body = utility.startsWith("-") ? utility.slice(1) : utility;
  for (const name of INSET_NAMES) {
    const value = utilityValue(body, name);
    if (value !== undefined && value.length > 0) return { name, value };
  }
  return undefined;
}

function validatePositionValue(value: string, label: string): void {
  if (value === "auto" || value === "full" || value === "px") return;
  if (/^\d+$/u.test(value)) {
    boundedUtilityNumber(value, label);
    return;
  }
  const fraction = /^(\d+)\/(\d+)$/u.exec(value);
  if (fraction !== null) {
    const numerator = fraction[1];
    const denominator = fraction[2];
    if (numerator === undefined || denominator === undefined || denominator === "0") {
      invalid("a non-zero bounded inset fraction", value);
    }
    boundedUtilityNumber(numerator, `${label} numerator`);
    boundedUtilityNumber(denominator, `${label} denominator`);
    return;
  }
  invalid("auto, full, px, or a bounded inset value", value);
}
