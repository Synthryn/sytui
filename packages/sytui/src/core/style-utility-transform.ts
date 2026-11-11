import { tokenizeCss } from "../spec/index.ts";

import type { ResolvedTheme } from "./style.ts";
import type { MutableStyle } from "./style-utilities.ts";
import { StyleInputError, invalid, limit, validateUtilityToken } from "./style-validation.ts";

/**
 * Transform utilities are admitted as a closed vocabulary, but the current
 * StyleIR has no typed transform field. Keep this boundary explicit instead
 * of pretending that a cell renderer can lower CSS transform syntax.
 */
export const TRANSFORM_UNSUPPORTED_REASON =
  "transform values are PaintIR-only until a typed StyleIR transform field exists";
export const TRANSFORM_UNSUPPORTED_REMEDY =
  "remove the transform utility or use a StyleIR revision with typed transform support";

/** The maximum UTF-8 payload retained while checking an arbitrary value. */
export const MAX_TRANSFORM_VALUE_BYTES = 128;

type TransformProperty =
  | "transform-origin"
  | "perspective-origin"
  | "perspective"
  | "translate"
  | "scale"
  | "rotate"
  | "skew"
  | "transform"
  | "zoom"
  | "transform-style"
  | "transform-box"
  | "backface-visibility";

interface ParsedTransformUtility {
  readonly property: TransformProperty;
}

const ORIGIN_VALUES = new Set([
  "center",
  "top",
  "top-right",
  "right",
  "bottom-right",
  "bottom",
  "bottom-left",
  "left",
  "top-left",
]);

const STATIC_TRANSFORM_UTILITIES: ReadonlyMap<string, TransformProperty> = new Map([
  ["translate-none", "translate"],
  ["translate-full", "translate"],
  ["-translate-full", "translate"],
  ["translate-x-full", "translate"],
  ["-translate-x-full", "translate"],
  ["translate-y-full", "translate"],
  ["-translate-y-full", "translate"],
  ["translate-3d", "translate"],
  ["scale-none", "scale"],
  ["scale-3d", "scale"],
  ["transform", "transform"],
  ["transform-cpu", "transform"],
  ["transform-gpu", "transform"],
  ["transform-none", "transform"],
  ["transform-flat", "transform-style"],
  ["transform-3d", "transform-style"],
  ["transform-content", "transform-box"],
  ["transform-border", "transform-box"],
  ["transform-fill", "transform-box"],
  ["transform-stroke", "transform-box"],
  ["transform-view", "transform-box"],
  ["backface-visible", "backface-visibility"],
  ["backface-hidden", "backface-visibility"],
  ["rotate-none", "rotate"],
]);

/**
 * Validate whether one utility belongs to the transform family.
 *
 * Theme maps are intentionally not consulted: this runtime has no transform
 * theme contract, so named values remain opaque and fail closed at apply time.
 */
export function validateTransformUtility(utility: string, _theme: ResolvedTheme): boolean {
  validateUtilityToken(utility);
  const parsed = parseTransformUtility(utility);
  if (parsed === null) return false;
  throw unsupportedTransform(parsed.property, utility);
}

/**
 * Transform application remains fail-closed until StyleIR admits a typed
 * transform field. The boolean return keeps this function compatible with the
 * other utility-family dispatchers for unknown utility bodies.
 */
export function applyTransformUtility(target: MutableStyle, utility: string): boolean {
  void target;
  validateUtilityToken(utility);
  const parsed = parseTransformUtility(utility);
  if (parsed === null) return false;
  throw unsupportedTransform(parsed.property, utility);
}

function unsupportedTransform(property: TransformProperty, utility: string): StyleInputError {
  return new StyleInputError(
    "SYTUI_STYLE_UNSUPPORTED_PROPERTY",
    "a typed StyleIR transform property",
    `${property}: ${utility}; ${TRANSFORM_UNSUPPORTED_REASON}`,
    TRANSFORM_UNSUPPORTED_REMEDY,
  );
}

function parseTransformUtility(utility: string): ParsedTransformUtility | null {
  const staticProperty = STATIC_TRANSFORM_UTILITIES.get(utility);
  if (staticProperty !== undefined) return { property: staticProperty };

  if (utility.startsWith("-") && utility.slice(1).startsWith("transform")) return null;

  const negative = utility.startsWith("-");
  const body = negative ? utility.slice(1) : utility;
  if (body.length === 0) return null;

  const origin = parseOrigin(body, "origin", "transform-origin");
  if (origin !== null) {
    if (negative) return null;
    return origin;
  }
  const perspectiveOrigin = parseOrigin(body, "perspective-origin", "perspective-origin");
  if (perspectiveOrigin !== null) {
    if (negative) return null;
    return perspectiveOrigin;
  }

  const perspective = parseValueFamily(body, "perspective", "perspective");
  if (perspective !== null) {
    if (negative || perspective.value === "none") return negative ? null : perspective;
    return perspective;
  }

  const translate = parseValueFamily(body, "translate", "translate");
  if (translate !== null) {
    if (translate.value === "none" || translate.value === "3d") return negative ? null : translate;
    return translate;
  }

  const scale = parseValueFamily(body, "scale", "scale");
  if (scale !== null) {
    if (scale.value === "none" || scale.value === "3d") return negative ? null : scale;
    return scale;
  }

  const rotate = parseValueFamily(body, "rotate", "rotate");
  if (rotate !== null) {
    if (rotate.value === "none") return negative ? null : rotate;
    return rotate;
  }

  const skew = parseValueFamily(body, "skew", "skew");
  if (skew !== null) return skew;

  const transform = parseValueFamily(body, "transform", "transform");
  if (transform !== null) return negative ? null : transform;

  const zoom = parseValueFamily(body, "zoom", "zoom");
  if (zoom !== null) return negative ? null : zoom;

  return null;
}

function parseOrigin(
  utility: string,
  prefix: string,
  property: "transform-origin" | "perspective-origin",
): ParsedTransformUtility | null {
  const value = utilityValue(utility, prefix);
  if (value === undefined) return null;
  validateTransformValue(value, `${prefix} value`);
  if (!isArbitraryValue(value) && !ORIGIN_VALUES.has(value)) {
    validateNamedTransformValue(value, `${prefix} value`);
  }
  return { property };
}

function parseValueFamily(
  utility: string,
  prefix: string,
  property: TransformProperty,
): (ParsedTransformUtility & { readonly value: string }) | null {
  const axes =
    prefix === "translate" || prefix === "scale" || prefix === "rotate"
      ? (["x", "y", "z"] as const)
      : prefix === "skew"
        ? (["x", "y"] as const)
        : null;
  const axis = axes !== null;
  if (axis) {
    for (const axisName of axes) {
      const axisMarker = `${prefix}-${axisName}-`;
      if (!utility.startsWith(axisMarker)) continue;
      const value = utility.slice(axisMarker.length);
      validateTransformValue(value, `${prefix}-${axisName} value`);
      return { property, value };
    }
  }
  const value = utilityValue(utility, prefix);
  if (value === undefined) return null;
  validateTransformValue(value, `${prefix} value`);

  if (prefix === "perspective" && (value === "origin" || value.startsWith("origin-"))) {
    return null;
  }
  if (prefix === "transform" && value !== "none" && value !== "cpu" && value !== "gpu") {
    if (!isArbitraryValue(value)) return null;
  }
  if (axis && (value === "x" || value === "y" || value === "z")) return null;
  return { property, value };
}

function utilityValue(utility: string, prefix: string): string | undefined {
  const marker = `${prefix}-`;
  return utility.startsWith(marker) ? utility.slice(marker.length) : undefined;
}

function validateTransformValue(value: string, label: string): void {
  if (value.length === 0) invalid(`a non-empty ${label}`, value);
  const bytes = new TextEncoder().encode(value).byteLength;
  if (bytes > MAX_TRANSFORM_VALUE_BYTES) limit(label, bytes);
  if (isArbitraryValue(value)) {
    const payload = value.slice(1, -1);
    if (payload.length === 0 || payload.includes("[") || payload.includes("]")) {
      invalid(`a bounded ${label} without nested brackets`, value);
    }
    if (payload.includes("{") || payload.includes("}")) {
      invalid(`a bounded ${label} without declaration braces`, value);
    }
    for (const character of payload) {
      const code = character.charCodeAt(0);
      if (code <= 0x1f || (code >= 0x7f && code <= 0x9f)) {
        invalid(`a bounded ${label} without control characters`, value);
      }
    }
    const css = tokenizeCss(payload.replaceAll("_", " "), {
      maxBytes: MAX_TRANSFORM_VALUE_BYTES,
      maxTokenBytes: MAX_TRANSFORM_VALUE_BYTES,
    });
    if (!css.ok) invalid(`a tokenizable ${label}`, value);
    return;
  }
  if (!/^[A-Za-z0-9%_./+~-]+$/u.test(value)) {
    invalid(`a bounded ${label}`, value);
  }
}

function validateNamedTransformValue(value: string, label: string): void {
  if (!/^[A-Za-z0-9%_./+~-]+$/u.test(value)) invalid(`a bounded ${label}`, value);
}

function isArbitraryValue(value: string): boolean {
  if (!value.startsWith("[")) return false;
  if (!value.endsWith("]")) invalid("a closed transform arbitrary value", value);
  return true;
}
