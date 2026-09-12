import type { ResolvedTheme } from "./style.ts";
import type { MutableStyle } from "./style-utilities.ts";
import type {
  MotionAuthoringInput,
  MotionEasing,
  MotionPropertyReference,
} from "./motion-authoring.ts";
import { invalid, limit, StyleInputError, validateUtilityToken } from "./style-validation.ts";

/** Maximum duration admitted by the Rust motion timeline contract. */
export const MAX_MOTION_DURATION_MS = 32_768;
/** Maximum delay admitted by the Rust motion timeline contract. */
export const MAX_MOTION_DELAY_MS = 32_768;
/** Maximum finite repeat count admitted by the Rust motion timeline contract. */
export const MAX_MOTION_REPEAT = 32_768;
/** Maximum UTF-8 bytes in a motion or keyframe name. */
export const MAX_MOTION_NAME_BYTES = 128;
/** Maximum properties in one bounded transition declaration. */
export const MAX_MOTION_PROPERTIES = 16;

export const MOTION_UNSUPPORTED_PROPERTY_CODE = "SYTUI_STYLE_UNSUPPORTED_PROPERTY" as const;
export const MOTION_UNSUPPORTED_REASON =
  "motion declarations require the explicit native motion authoring handoff";
export const MOTION_UNSUPPORTED_REMEDY =
  "compile the motion utilities with a native motion authoring adapter";

/** Canonical motion spellings retained for compatibility inventory tooling. */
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

const DEFAULT_TRANSITION_PROPERTIES = Object.freeze([
  "color",
  "background-color",
  "border-color",
  "opacity",
] as const);

const TRANSITION_GROUPS: Readonly<Record<string, readonly string[]>> = Object.freeze({
  all: DEFAULT_TRANSITION_PROPERTIES,
  colors: Object.freeze(["color", "background-color", "border-color"]),
  opacity: Object.freeze(["opacity"]),
});

type ParsedMotionUtility =
  | Readonly<{
      readonly kind: "transition";
      readonly property: "transition-property";
      readonly utility: string;
      readonly properties: readonly MotionPropertyReference[];
      readonly disabled: boolean;
    }>
  | Readonly<{
      readonly kind: "duration" | "delay";
      readonly property: "transition-duration" | "transition-delay";
      readonly utility: string;
      readonly value: number;
    }>
  | Readonly<{
      readonly kind: "easing";
      readonly property: "transition-timing-function";
      readonly utility: string;
      readonly value: MotionEasing;
    }>
  | Readonly<{
      readonly kind: "animation";
      readonly property: "animation";
      readonly utility: string;
      readonly name: string;
    }>
  | Readonly<{
      readonly kind: "unsupported";
      readonly property: "transition-behavior";
      readonly utility: string;
    }>;

/** Build the Rust-owned declaration record for active motion utility tokens. */
export function motionAuthoringInput(
  utilities: readonly string[],
  policy: MotionPolicy = "full",
): MotionAuthoringInput {
  let properties: readonly MotionPropertyReference[] = [];
  let durationMs = 0;
  let delayMs = 0;
  let easing: MotionEasing = "ease";
  let hasTiming = false;
  let disabled = false;
  const animations: { readonly name: string; readonly timing: { readonly durationMs: number } }[] =
    [];

  for (const utility of utilities) {
    const parsed = parseMotionUtility(utility);
    if (parsed === null) continue;
    if (parsed.kind === "unsupported") {
      throw unsupportedMotionUtility(parsed.utility, "SYTUI_STYLE_UNSUPPORTED_PROPERTY");
    }
    switch (parsed.kind) {
      case "transition":
        properties = parsed.properties;
        disabled = parsed.disabled;
        break;
      case "duration":
        durationMs = parsed.value;
        hasTiming = true;
        break;
      case "delay":
        delayMs = parsed.value;
        hasTiming = true;
        break;
      case "easing":
        easing = parsed.value;
        hasTiming = true;
        break;
      case "animation":
        if (parsed.name !== "none") animations.push({ name: parsed.name, timing: { durationMs } });
        break;
    }
  }

  const transitions =
    !disabled && (properties.length > 0 || hasTiming)
      ? [
          {
            properties: properties.length > 0 ? properties : DEFAULT_TRANSITION_PROPERTIES,
            timing: { durationMs, delayMs, easing },
          },
        ]
      : [];
  return {
    policy,
    transitions,
    ...(animations.length === 0 ? {} : { animations }),
  };
}

/** Convert reduced-motion evidence to the policy understood by Rust. */
export function motionPolicy(reducedMotion: boolean, disabled = false): MotionPolicy {
  if (disabled) return "disabled";
  return reducedMotion ? "reduced" : "full";
}

/** Return a stable unsupported diagnostic without mutating a style. */
export function motionUtilityDiagnostic(
  utility: string,
  theme?: ResolvedTheme,
): MotionUtilityDiagnostic {
  const parsed = parseMotionUtility(utility, theme);
  if (parsed === null) invalid("a recognized motion utility", utility);
  return Object.freeze({
    code: MOTION_UNSUPPORTED_PROPERTY_CODE,
    property:
      parsed.property === "transition-property" && utility.startsWith("transition-")
        ? "transition-property"
        : parsed.property,
    utility,
    reason: MOTION_UNSUPPORTED_REASON,
    remedy: MOTION_UNSUPPORTED_REMEDY,
  });
}

/** Validate one motion utility without claiming that a host will schedule it. */
export function validateMotionUtility(
  utility: string,
  theme?: ResolvedTheme,
  authoring = false,
): boolean {
  validateUtilityToken(utility);
  const parsed = parseMotionUtility(utility, theme);
  if (parsed === null) return false;
  if (parsed.kind === "unsupported") {
    throw unsupportedMotionUtility(parsed.utility, "SYTUI_STYLE_UNSUPPORTED_PROPERTY");
  }
  if (!authoring) {
    throw unsupportedMotionUtility(utility);
  }
  return true;
}

/** Retain one motion utility for the compiler's native authoring handoff. */
export function applyMotionUtility(
  target: MutableStyle,
  utility: string,
  authoring = false,
): boolean {
  if (!validateMotionUtility(utility, undefined, authoring)) return false;
  target.motionUtilities.push(utility);
  return true;
}

function parseMotionUtility(utility: string, _theme?: ResolvedTheme): ParsedMotionUtility | null {
  validateUtilityToken(utility);
  if (utility === "transition") {
    return {
      kind: "transition",
      property: "transition-property",
      utility,
      properties: DEFAULT_TRANSITION_PROPERTIES,
      disabled: false,
    };
  }
  if (utility === "transition-none") {
    return {
      kind: "transition",
      property: "transition-property",
      utility,
      properties: [],
      disabled: true,
    };
  }
  if (utility === "transition-discrete" || utility === "transition-normal") {
    return {
      kind: "unsupported",
      property: "transition-behavior",
      utility,
    };
  }
  if (utility.startsWith("transition-")) {
    return {
      kind: "transition",
      property: "transition-property",
      utility,
      properties: parseTransitionValue(utility.slice("transition-".length), utility),
      disabled: false,
    };
  }
  if (utility.startsWith("duration-")) {
    return {
      kind: "duration",
      property: "transition-duration",
      utility,
      value: parseTime(utility.slice("duration-".length), "duration", utility),
    };
  }
  if (utility.startsWith("delay-")) {
    return {
      kind: "delay",
      property: "transition-delay",
      utility,
      value: parseTime(utility.slice("delay-".length), "delay", utility),
    };
  }
  if (utility.startsWith("ease-")) {
    return {
      kind: "easing",
      property: "transition-timing-function",
      utility,
      value: parseEasing(utility.slice("ease-".length), utility),
    };
  }
  if (utility === "animate-none") {
    return { kind: "animation", property: "animation", utility, name: "none" };
  }
  if (utility.startsWith("animate-")) {
    return {
      kind: "animation",
      property: "animation",
      utility,
      name: parseAnimationName(utility.slice("animate-".length), utility),
    };
  }
  return null;
}

function parseTransitionValue(value: string, utility: string): readonly MotionPropertyReference[] {
  const group = TRANSITION_GROUPS[value];
  if (group !== undefined) return group;
  if (value === "initial") return DEFAULT_TRANSITION_PROPERTIES;
  const raw =
    value.startsWith("[") && value.endsWith("]")
      ? decodeArbitrary(value.slice(1, -1), utility)
      : value;
  const properties = raw.split(",").flatMap((part) => part.trim().split(/\s+/u));
  if (
    properties.length === 0 ||
    properties.length > MAX_MOTION_PROPERTIES ||
    properties.some((part) => part.length === 0)
  ) {
    invalid("a bounded transition property list", utility);
  }
  for (const property of properties) validatePropertyName(property, utility);
  return properties;
}

function parseAnimationName(value: string, utility: string): string {
  const decoded =
    value.startsWith("[") && value.endsWith("]")
      ? decodeArbitrary(value.slice(1, -1), utility)
      : value;
  const name = decoded.split(/\s+/u, 1)[0] ?? "";
  if (!/^[A-Za-z_][A-Za-z0-9_-]*$/u.test(name) || utf8Bytes(name) > MAX_MOTION_NAME_BYTES) {
    invalid("a bounded animation or keyframe name", utility);
  }
  return name;
}

function parseTime(value: string, label: string, utility: string): number {
  if (value === "initial") return 0;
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
  return milliseconds;
}

function parseEasing(value: string, utility: string): MotionEasing {
  if (value === "initial") return "ease";
  if (value === "linear" || value === "ease") return value;
  if (value === "in") return "ease-in";
  if (value === "out") return "ease-out";
  if (value === "in-out") return "ease-in-out";
  if (value === "start") return "step-start";
  if (value === "end") return "step-end";
  const decoded =
    value.startsWith("[") && value.endsWith("]")
      ? decodeArbitrary(value.slice(1, -1), utility)
      : value;
  const cubic = /^cubic-bezier\(([^,]+),([^,]+),([^,]+),([^)]+)\)$/u.exec(decoded);
  if (cubic !== null) {
    const points = cubic.slice(1).map(Number);
    if (
      points.every(Number.isFinite) &&
      points[0] >= 0 &&
      points[0] <= 1 &&
      points[2] >= 0 &&
      points[2] <= 1 &&
      points[1] >= -1 &&
      points[1] <= 2 &&
      points[3] >= -1 &&
      points[3] <= 2
    ) {
      return {
        kind: "cubic-bezier",
        x1: points[0] ?? 0,
        y1: points[1] ?? 0,
        x2: points[2] ?? 0,
        y2: points[3] ?? 0,
      };
    }
  }
  const steps = /^steps\((\d+)(?:,(start|end))?\)$/u.exec(decoded);
  if (steps !== null) {
    const count = Number(steps[1]);
    if (!Number.isSafeInteger(count) || count < 1 || count > MAX_MOTION_REPEAT) {
      limit("motion steps count", count);
    }
    return { kind: "steps", count, start: steps[2] === "start" };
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

function unsupportedMotionUtility(
  utility: string,
  code:
    | "SYTUI_REQUIRED_FEATURE_UNAVAILABLE"
    | "SYTUI_STYLE_UNSUPPORTED_PROPERTY" = "SYTUI_REQUIRED_FEATURE_UNAVAILABLE",
): StyleInputError {
  return new StyleInputError(
    code,
    "the explicit native motion authoring handoff",
    utility,
    MOTION_UNSUPPORTED_REMEDY,
  );
}
