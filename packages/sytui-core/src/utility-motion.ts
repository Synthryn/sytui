import type { ResolvedTheme } from "./style.ts";
import type { MutableStyle } from "./style-utilities.ts";
import { invalid, limit, StyleInputError, validateUtilityToken } from "./style-validation.ts";

/** Bounds shared with the current terminal-safe style scalar contract. */
export const MAX_MOTION_DURATION_MS = 32_768;
export const MAX_MOTION_DELAY_MS = 32_768;
export const MAX_MOTION_NAME_BYTES = 128;
export const MAX_MOTION_PROPERTIES = 16;
export const MAX_MOTION_REPEAT = 32_768;

export const MOTION_UNSUPPORTED_PROPERTY_CODE = "SYTUI_STYLE_UNSUPPORTED_PROPERTY" as const;
export const MOTION_UNAVAILABLE_CODE = "SYTUI_STYLE_UNSUPPORTED_CAPABILITY" as const;
export const MOTION_UNSUPPORTED_REASON =
  "motion declarations have no current typed StyleIR or terminal scheduler route";
export const MOTION_UNSUPPORTED_REMEDY =
  "remove the motion utility or use a StyleIR revision with a typed terminal motion route";

export const MOTION_CANONICAL_TOKENS = Object.freeze([
  "ease-linear",
  "ease-*",
  "duration-75",
  "duration-100",
  "duration-150",
  "duration-200",
  "duration-300",
  "duration-500",
  "duration-700",
  "duration-1000",
  "delay-75",
  "delay-100",
  "delay-150",
  "delay-200",
  "delay-300",
  "delay-500",
  "delay-700",
  "delay-1000",
  "transition",
  "transition-*",
  "animate-bounce",
  "animate-none",
  "animate-ping",
  "animate-pulse",
  "animate-spin",
] as const);

export type MotionPolicy = "full" | "reduced" | "disabled";
export type MotionProperty =
  | "transition-property"
  | "transition-duration"
  | "transition-delay"
  | "transition-timing-function"
  | "transition-behavior"
  | "animation";

export interface MotionUtilityIntent {
  readonly property: MotionProperty;
  readonly utility: string;
  readonly value: string | null;
}

export interface MotionUtilityDiagnostic {
  readonly code: typeof MOTION_UNSUPPORTED_PROPERTY_CODE;
  readonly property: MotionProperty;
  readonly utility: string;
  readonly reason: string;
  readonly remedy: string;
}

const TRANSITION_GROUPS: Readonly<Record<string, readonly string[]>> = Object.freeze({
  all: Object.freeze(["all"]),
  colors: Object.freeze([
    "color",
    "background-color",
    "border-color",
    "outline-color",
    "text-decoration-color",
    "fill",
    "stroke",
  ]),
  opacity: Object.freeze(["opacity"]),
  shadow: Object.freeze(["box-shadow"]),
  transform: Object.freeze(["transform", "translate", "scale", "rotate"]),
});

/** Convert reduced-motion evidence to the policy understood by later phases. */
export function motionPolicy(reducedMotion: boolean, disabled = false): MotionPolicy {
  if (disabled) return "disabled";
  return reducedMotion ? "reduced" : "full";
}

/**
 * Return a stable unsupported diagnostic without mutating a style.
 *
 * Parsing still happens first, so malformed values report their boundary error
 * rather than being hidden behind the unavailable-runtime diagnostic.
 */
export function motionUtilityDiagnostic(
  utility: string,
  theme?: ResolvedTheme,
): MotionUtilityDiagnostic {
  const parsed = parseMotionUtility(utility, theme);
  if (parsed === null) invalid("a recognized unsupported motion utility", utility);
  return Object.freeze({
    code: MOTION_UNSUPPORTED_PROPERTY_CODE,
    property: parsed.property,
    utility,
    reason: MOTION_UNSUPPORTED_REASON,
    remedy: MOTION_UNSUPPORTED_REMEDY,
  });
}

/** Validate a motion utility and report its absent terminal route explicitly. */
export function validateMotionUtility(utility: string, theme?: ResolvedTheme): boolean {
  validateUtilityToken(utility);
  const diagnostic = motionUtilityDiagnosticOrNull(utility, theme);
  if (diagnostic === null) return false;
  throw unsupportedMotion(diagnostic);
}

/**
 * Apply one motion utility through the family boundary.
 *
 * The current StyleIR has no motion field, so recognized values must fail
 * closed. Unknown utility bodies return false and do not touch the target.
 */
export function applyMotionUtility(target: MutableStyle, utility: string): boolean {
  void target;
  return validateMotionUtility(utility);
}

function motionUtilityDiagnosticOrNull(
  utility: string,
  theme?: ResolvedTheme,
): MotionUtilityDiagnostic | null {
  const parsed = parseMotionUtility(utility, theme);
  if (parsed === null) return null;
  return Object.freeze({
    code: MOTION_UNSUPPORTED_PROPERTY_CODE,
    property: parsed.property,
    utility,
    reason: MOTION_UNSUPPORTED_REASON,
    remedy: MOTION_UNSUPPORTED_REMEDY,
  });
}

function unsupportedMotion(diagnostic: MotionUtilityDiagnostic): StyleInputError {
  return new StyleInputError(
    "SYTUI_REQUIRED_FEATURE_UNAVAILABLE",
    `a typed StyleIR motion property (${diagnostic.property})`,
    `${diagnostic.property}: ${diagnostic.utility}; ${diagnostic.reason}`,
    diagnostic.remedy,
  );
}

function parseMotionUtility(utility: string, _theme?: ResolvedTheme): MotionUtilityIntent | null {
  validateUtilityToken(utility);
  if (utility === "transition") return intent("transition-property", utility, "default");
  if (utility === "transition-none") return intent("transition-property", utility, "none");
  if (utility === "transition-discrete") {
    return intent("transition-behavior", utility, "allow-discrete");
  }
  if (utility === "transition-normal") return intent("transition-behavior", utility, "normal");
  if (utility.startsWith("transition-")) {
    const value = utility.slice("transition-".length);
    parseTransitionValue(value, utility);
    return intent("transition-property", utility, value);
  }

  if (utility.startsWith("duration-")) {
    const value = utility.slice("duration-".length);
    parseTime(value, "duration", utility);
    return intent("transition-duration", utility, value);
  }
  if (utility.startsWith("delay-")) {
    const value = utility.slice("delay-".length);
    parseTime(value, "delay", utility);
    return intent("transition-delay", utility, value);
  }
  if (utility.startsWith("ease-")) {
    const value = utility.slice("ease-".length);
    parseEasing(value, utility);
    return intent("transition-timing-function", utility, value);
  }

  if (utility === "animate-none") return intent("animation", utility, "none");
  if (utility.startsWith("animate-")) {
    const value = utility.slice("animate-".length);
    parseAnimationName(value, utility);
    return intent("animation", utility, value);
  }
  return null;
}

function intent(property: MotionProperty, utility: string, value: string): MotionUtilityIntent {
  return Object.freeze({ property, utility, value });
}

function parseTransitionValue(value: string, utility: string): void {
  if (TRANSITION_GROUPS[value] !== undefined || value === "initial") return;
  if (value.startsWith("[") && value.endsWith("]")) {
    const raw = decodeArbitrary(value.slice(1, -1), utility);
    const properties = raw.split(",").flatMap((part) => part.trim().split(/\s+/u));
    if (
      properties.length === 0 ||
      properties.length > MAX_MOTION_PROPERTIES ||
      properties.some((part) => part.length === 0)
    ) {
      invalid("a bounded transition property list", utility);
    }
    for (const property of properties) validatePropertyName(property, utility);
    return;
  }
  validatePropertyName(value, utility);
}

function parseAnimationName(value: string, utility: string): void {
  const decoded =
    value.startsWith("[") && value.endsWith("]")
      ? decodeArbitrary(value.slice(1, -1), utility)
      : value;
  const name = decoded.split(/\s+/u, 1)[0] ?? "";
  if (!/^[A-Za-z_][A-Za-z0-9_-]*$/u.test(name) || utf8Bytes(name) > MAX_MOTION_NAME_BYTES) {
    invalid("a bounded animation or keyframe name", utility);
  }
}

function parseTime(value: string, label: string, utility: string): void {
  if (value === "initial") return;
  const decoded =
    value.startsWith("[") && value.endsWith("]")
      ? decodeArbitrary(value.slice(1, -1), utility)
      : value;
  const match = /^(\d+(?:\.\d+)?)(ms|s)?$/u.exec(decoded.trim());
  if (match === null) invalid(`a bounded non-negative ${label}`, utility);
  const amount = Number(match[1]);
  if (match[2] === undefined && !Number.isSafeInteger(amount)) {
    invalid(`a bounded integer ${label} or a CSS time unit`, utility);
  }
  const milliseconds = match[2] === "s" ? amount * 1_000 : amount;
  const bound = label === "duration" ? MAX_MOTION_DURATION_MS : MAX_MOTION_DELAY_MS;
  if (!Number.isSafeInteger(milliseconds) || milliseconds < 0 || milliseconds > bound) {
    limit(`${label} milliseconds`, milliseconds);
  }
}

function parseEasing(value: string, utility: string): void {
  if (value === "linear" || value === "in" || value === "out" || value === "in-out") return;
  if (value === "initial") return;
  const decoded =
    value.startsWith("[") && value.endsWith("]")
      ? decodeArbitrary(value.slice(1, -1), utility)
      : value;
  if (/^cubic-bezier\(([^,]+),([^,]+),([^,]+),([^)]+)\)$/u.test(decoded)) return;
  if (/^steps\(\d+(?:,(?:start|end))?\)$/u.test(decoded)) return;
  if (/^[A-Za-z_][A-Za-z0-9_-]*$/u.test(decoded) && utf8Bytes(decoded) <= MAX_MOTION_NAME_BYTES) {
    return;
  }
  invalid("a bounded timing function", utility);
}

function validatePropertyName(value: string, utility: string): void {
  if (
    !/^(?:--[A-Za-z0-9_-]+|[A-Za-z][A-Za-z0-9_-]*)$/u.test(value) ||
    utf8Bytes(value) > MAX_MOTION_NAME_BYTES
  ) {
    invalid("a bounded transition property name", utility);
  }
}

function decodeArbitrary(value: string, utility: string): string {
  const decoded = value.replaceAll("_", " ").trim();
  if (decoded.length === 0 || utf8Bytes(decoded) > MAX_MOTION_NAME_BYTES * 8) {
    invalid("a bounded arbitrary motion value", utility);
  }
  return decoded;
}

function utf8Bytes(value: string): number {
  return new TextEncoder().encode(value).byteLength;
}
