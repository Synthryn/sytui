import type { ResolvedTheme } from "./style.ts";
import { invalid, limit, validateUtilityToken } from "./style-validation.ts";
import { utilityValue } from "./style-utility-values.ts";

/** Keep motion metadata within the same terminal-safe scalar bound as layout values. */
export const MAX_MOTION_DURATION_MS = 32_768;
export const MAX_MOTION_DELAY_MS = 32_768;
export const MAX_MOTION_REPEAT = 32_768;
export const MAX_MOTION_NAME_BYTES = 128;
export const MAX_MOTION_PROPERTIES = 16;
export const MAX_MOTION_KEYFRAMES = 64;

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
export type MotionStatus = "enabled" | "simplified" | "disabled";
export type MotionDiagnosticCode =
  | "SYTUI_MOTION_ANIMATION_UNAVAILABLE"
  | "SYTUI_MOTION_UNSUPPORTED_VALUE"
  | "SYTUI_MOTION_SIMPLIFIED"
  | "SYTUI_MOTION_DISABLED";

export type MotionEasingName =
  | "linear"
  | "ease"
  | "ease-in"
  | "ease-out"
  | "ease-in-out"
  | "step-start"
  | "step-end";

export interface MotionCubicBezier {
  readonly kind: "cubic-bezier";
  readonly x1: number;
  readonly y1: number;
  readonly x2: number;
  readonly y2: number;
}

export interface MotionSteps {
  readonly kind: "steps";
  readonly count: number;
  readonly start: boolean;
}

/** Unknown CSS easing is retained for diagnostics instead of being dropped. */
export interface MotionUnsupportedEasing {
  readonly kind: "unsupported";
  readonly value: string;
}

export type MotionEasing =
  | MotionEasingName
  | MotionCubicBezier
  | MotionSteps
  | MotionUnsupportedEasing;

export type MotionAnimationDirection = "normal" | "reverse" | "alternate" | "alternate-reverse";
export type MotionAnimationFill = "none" | "backwards" | "forwards" | "both";
export type MotionAnimationPlayState = "running" | "paused";
export type MotionRepeat = number | "infinite";

export interface MotionTiming {
  readonly durationMs: number;
  readonly delayMs: number;
  readonly easing: MotionEasing;
}

export interface MotionKeyframe {
  readonly offset: number;
  readonly declarations: Readonly<Record<string, string>>;
  readonly easing?: MotionEasing;
}

export interface MotionDiagnostic {
  readonly code: MotionDiagnosticCode;
  readonly utility: string;
  readonly detail: string;
}

export interface MotionTransitionState extends MotionTiming {
  readonly properties: readonly string[];
  readonly behavior: "normal" | "allow-discrete";
  readonly status: MotionStatus;
}

export interface MotionAnimationState extends MotionTiming {
  readonly name: string | null;
  readonly iterationCount: MotionRepeat;
  readonly direction: MotionAnimationDirection;
  readonly fillMode: MotionAnimationFill;
  readonly playState: MotionAnimationPlayState;
  readonly keyframes: readonly MotionKeyframe[];
  readonly status: MotionStatus;
}

export interface MutableMotionState {
  transition: MotionTransitionState;
  animation: MotionAnimationState;
  policy: MotionPolicy;
  diagnostics: MotionDiagnostic[];
}

/** A structural target keeps this family independent of central style wiring. */
export interface MotionUtilityTarget {
  motion?: MutableMotionState;
}

const DEFAULT_TRANSITION_PROPERTIES = Object.freeze([
  "color",
  "background-color",
  "border-color",
  "outline-color",
  "text-decoration-color",
  "fill",
  "stroke",
  "opacity",
  "box-shadow",
  "transform",
  "translate",
  "scale",
  "rotate",
  "filter",
] as const);

const TRANSITION_PROPERTY_GROUPS: Readonly<Record<string, readonly string[]>> = Object.freeze({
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

const TRANSITION_RUNTIME_PROPERTIES: ReadonlySet<string> = new Set([
  ...DEFAULT_TRANSITION_PROPERTIES,
  "width",
  "height",
  "gap",
  "padding",
  "border-radius",
]);

interface BuiltinAnimation {
  readonly durationMs: number;
  readonly easing: MotionEasing;
  readonly iterationCount: MotionRepeat;
  readonly keyframes: readonly MotionKeyframe[];
}

const BUILTIN_ANIMATIONS: Readonly<Record<string, BuiltinAnimation>> = Object.freeze({
  spin: Object.freeze({
    durationMs: 1_000,
    easing: "linear",
    iterationCount: "infinite",
    keyframes: Object.freeze([
      Object.freeze({ offset: 0, declarations: Object.freeze({ transform: "rotate(0deg)" }) }),
      Object.freeze({ offset: 1, declarations: Object.freeze({ transform: "rotate(360deg)" }) }),
    ]),
  }),
  ping: Object.freeze({
    durationMs: 1_000,
    easing: "ease-out",
    iterationCount: "infinite",
    keyframes: Object.freeze([
      Object.freeze({
        offset: 0,
        declarations: Object.freeze({ transform: "scale(1)", opacity: "1" }),
      }),
      Object.freeze({
        offset: 0.75,
        declarations: Object.freeze({ transform: "scale(2)", opacity: "0" }),
      }),
      Object.freeze({
        offset: 1,
        declarations: Object.freeze({ transform: "scale(2)", opacity: "0" }),
      }),
    ]),
  }),
  pulse: Object.freeze({
    durationMs: 2_000,
    easing: "ease-in-out",
    iterationCount: "infinite",
    keyframes: Object.freeze([
      Object.freeze({ offset: 0, declarations: Object.freeze({ opacity: "1" }) }),
      Object.freeze({ offset: 0.5, declarations: Object.freeze({ opacity: "0.5" }) }),
      Object.freeze({ offset: 1, declarations: Object.freeze({ opacity: "1" }) }),
    ]),
  }),
  bounce: Object.freeze({
    durationMs: 1_000,
    easing: "ease",
    iterationCount: "infinite",
    keyframes: Object.freeze([
      Object.freeze({ offset: 0, declarations: Object.freeze({ transform: "translateY(-25%)" }) }),
      Object.freeze({ offset: 0.5, declarations: Object.freeze({ transform: "none" }) }),
      Object.freeze({ offset: 1, declarations: Object.freeze({ transform: "translateY(-25%)" }) }),
    ]),
  }),
});

const MOTION_EASINGS: ReadonlySet<string> = new Set([
  "linear",
  "ease",
  "ease-in",
  "ease-out",
  "ease-in-out",
  "step-start",
  "step-end",
]);

function isMotionEasingName(value: string): value is MotionEasingName {
  return MOTION_EASINGS.has(value);
}

export function createMotionState(policy: MotionPolicy = "full"): MutableMotionState {
  return {
    transition: {
      properties: Object.freeze([]),
      durationMs: 0,
      delayMs: 0,
      easing: "ease",
      behavior: "normal",
      status: policy === "disabled" ? "disabled" : policy === "reduced" ? "simplified" : "enabled",
    },
    animation: {
      name: null,
      durationMs: 0,
      delayMs: 0,
      easing: "ease",
      iterationCount: 1,
      direction: "normal",
      fillMode: "none",
      playState: "running",
      keyframes: Object.freeze([]),
      status: "disabled",
    },
    policy,
    diagnostics: [],
  };
}

/** Convert reduced-motion evidence into the scheduler policy used by this family. */
export function motionPolicy(reducedMotion: boolean, disabled = false): MotionPolicy {
  if (disabled) return "disabled";
  return reducedMotion ? "reduced" : "full";
}

/** Apply a host policy without reading a clock or scheduling a frame. */
export function setMotionPolicy(target: MotionUtilityTarget, policy: MotionPolicy): void {
  const motion = ensureMotion(target);
  motion.policy = policy;
  const transition = motion.transition;
  const animation = motion.animation;
  if (policy === "full") {
    motion.transition = { ...transition, status: "enabled" };
    motion.animation = {
      ...animation,
      status:
        animation.name === null
          ? "disabled"
          : animation.status === "disabled"
            ? "disabled"
            : "enabled",
    };
    return;
  }
  const simplified = policy === "reduced";
  const code: MotionDiagnosticCode = simplified
    ? "SYTUI_MOTION_SIMPLIFIED"
    : "SYTUI_MOTION_DISABLED";
  const detail = simplified
    ? "reduced-motion policy collapsed duration, delay, and repeats"
    : "motion policy disabled this timeline";
  addDiagnostic(motion, { code, utility: "motion-policy", detail });
  motion.transition = {
    ...transition,
    durationMs: 0,
    delayMs: 0,
    easing: "linear",
    status: simplified ? "simplified" : "disabled",
  };
  motion.animation = {
    ...animation,
    durationMs: 0,
    delayMs: 0,
    easing: "linear",
    iterationCount: simplified ? 1 : 0,
    status: simplified ? "simplified" : "disabled",
  };
}

export function validateMotionUtility(utility: string, _theme?: ResolvedTheme): boolean {
  validateUtilityToken(utility);
  if (utility === "transition" || utility === "transition-none") return true;
  if (utility === "transition-discrete" || utility === "transition-normal") return true;
  if (utility.startsWith("transition-")) {
    parseTransitionProperties(utility.slice("transition-".length), utility);
    return true;
  }
  const duration = utilityValue(utility, "duration");
  if (duration !== undefined) {
    parseTime(duration, "duration", utility);
    return true;
  }
  const delay = utilityValue(utility, "delay");
  if (delay !== undefined) {
    parseTime(delay, "delay", utility);
    return true;
  }
  const ease = utility.startsWith("ease-") ? utility.slice("ease-".length) : undefined;
  if (ease !== undefined) {
    parseEasing(ease, utility);
    return true;
  }
  if (utility === "animate-none") return true;
  const animation = utilityValue(utility, "animate");
  if (animation !== undefined) {
    parseAnimationName(animation, utility);
    return true;
  }
  return false;
}

/** Apply one motion utility to a mutable style target. */
export function applyMotionUtility(target: MotionUtilityTarget, utility: string): boolean {
  validateMotionUtility(utility);
  const motion = ensureMotion(target);
  if (utility === "transition") {
    motion.transition = transitionUpdate(motion, {
      properties: DEFAULT_TRANSITION_PROPERTIES,
      status: "enabled",
    });
    return true;
  }
  if (utility === "transition-none") {
    motion.transition = transitionUpdate(motion, { properties: [], status: "disabled" });
    return true;
  }
  if (utility === "transition-discrete" || utility === "transition-normal") {
    motion.transition = transitionUpdate(motion, {
      behavior: utility === "transition-discrete" ? "allow-discrete" : "normal",
    });
    return true;
  }
  if (utility.startsWith("transition-")) {
    const properties = parseTransitionProperties(utility.slice("transition-".length), utility);
    for (const property of properties) {
      if (property !== "all" && !TRANSITION_RUNTIME_PROPERTIES.has(property)) {
        addDiagnostic(motion, {
          code: "SYTUI_MOTION_UNSUPPORTED_VALUE",
          utility,
          detail: `transition property ${property} has no admitted terminal interpolation contract`,
        });
      }
    }
    motion.transition = transitionUpdate(motion, { properties, status: "enabled" });
    return true;
  }
  const duration = utilityValue(utility, "duration");
  if (duration !== undefined) {
    motion.transition = transitionUpdate(motion, {
      durationMs: parseTime(duration, "duration", utility),
    });
    return true;
  }
  const delay = utilityValue(utility, "delay");
  if (delay !== undefined) {
    motion.transition = transitionUpdate(motion, {
      delayMs: parseTime(delay, "delay", utility),
    });
    return true;
  }
  const ease = utility.startsWith("ease-") ? utility.slice("ease-".length) : undefined;
  if (ease !== undefined) {
    const easing = parseEasing(ease, utility);
    if (typeof easing === "object" && easing.kind === "unsupported") {
      addDiagnostic(motion, {
        code: "SYTUI_MOTION_UNSUPPORTED_VALUE",
        utility,
        detail: "custom CSS timing functions have no admitted terminal interpolation contract",
      });
    }
    motion.transition = transitionUpdate(motion, { easing });
    return true;
  }
  if (utility === "animate-none") {
    motion.animation = animationUpdate(motion, {
      name: null,
      keyframes: [],
      status: "disabled",
      iterationCount: 1,
    });
    return true;
  }
  const animation = utilityValue(utility, "animate");
  if (animation !== undefined) {
    applyAnimation(motion, animation, utility);
    return true;
  }
  return false;
}

function applyAnimation(motion: MutableMotionState, source: string, utility: string): void {
  const name = parseAnimationName(source, utility);
  const builtin = BUILTIN_ANIMATIONS[name];
  if (builtin === undefined) {
    motion.animation = animationUpdate(motion, {
      name,
      keyframes: [],
      status: "disabled",
      iterationCount: 1,
    });
    addDiagnostic(motion, {
      code: "SYTUI_MOTION_ANIMATION_UNAVAILABLE",
      utility,
      detail: "custom CSS keyframes have no admitted terminal runtime timeline",
    });
    return;
  }
  motion.animation = animationUpdate(motion, {
    name,
    durationMs: builtin.durationMs,
    easing: builtin.easing,
    iterationCount: builtin.iterationCount,
    keyframes: builtin.keyframes,
    status: "enabled",
  });
}

function transitionUpdate(
  motion: MutableMotionState,
  update: Partial<MotionTransitionState>,
): MotionTransitionState {
  const transition = { ...motion.transition, ...update };
  return policyTiming(motion, motion.policy, transition, "transition");
}

function animationUpdate(
  motion: MutableMotionState,
  update: Partial<MotionAnimationState>,
): MotionAnimationState {
  const animation = { ...motion.animation, ...update };
  return policyTiming(motion, motion.policy, animation, "animation");
}

function policyTiming(
  motion: MutableMotionState,
  policy: MotionPolicy,
  value: MotionTransitionState,
  utility: string,
): MotionTransitionState;
function policyTiming(
  motion: MutableMotionState,
  policy: MotionPolicy,
  value: MotionAnimationState,
  utility: string,
): MotionAnimationState;
function policyTiming(
  motion: MutableMotionState,
  policy: MotionPolicy,
  value: MotionTransitionState | MotionAnimationState,
  utility: string,
): MotionTransitionState | MotionAnimationState {
  if (policy === "full" || value.status === "disabled") return value;
  const simplified = policy === "reduced";
  addDiagnostic(motion, {
    code: simplified ? "SYTUI_MOTION_SIMPLIFIED" : "SYTUI_MOTION_DISABLED",
    utility,
    detail: simplified
      ? "reduced-motion policy collapsed duration, delay, and repeats"
      : "motion policy disabled this timeline",
  });
  const status: MotionStatus = simplified ? "simplified" : "disabled";
  const easing: MotionEasing = "linear";
  const result = {
    ...value,
    durationMs: 0,
    delayMs: 0,
    easing,
    status,
  };
  return isAnimationState(value) ? { ...result, iterationCount: simplified ? 1 : 0 } : result;
}

function isAnimationState(
  value: MotionTransitionState | MotionAnimationState,
): value is MotionAnimationState {
  return "name" in value;
}

function ensureMotion(target: MotionUtilityTarget): MutableMotionState {
  if (target.motion === undefined) target.motion = createMotionState();
  return target.motion;
}

function addDiagnostic(motion: MutableMotionState, diagnostic: MotionDiagnostic): void {
  if (
    motion.diagnostics.some(
      (entry) =>
        entry.code === diagnostic.code &&
        entry.utility === diagnostic.utility &&
        entry.detail === diagnostic.detail,
    )
  ) {
    return;
  }
  if (motion.diagnostics.length >= MAX_MOTION_PROPERTIES) {
    limit("motion diagnostic count", motion.diagnostics.length + 1);
  }
  motion.diagnostics.push(Object.freeze(diagnostic));
}

function parseTransitionProperties(source: string, utility: string): readonly string[] {
  const group = TRANSITION_PROPERTY_GROUPS[source];
  if (group !== undefined) return group;
  if (source === "initial") return Object.freeze([]);
  if (source.startsWith("[") && source.endsWith("]")) {
    const raw = decodeArbitrary(source.slice(1, -1), utility);
    const commaValues = raw.split(",");
    if (commaValues.some((value) => value.trim().length === 0)) {
      invalid("a bounded transition property list", utility);
    }
    const properties = commaValues.flatMap((value) => value.trim().split(/\s+/u));
    if (properties.length === 0 || properties.length > MAX_MOTION_PROPERTIES) {
      invalid("a bounded transition property list", utility);
    }
    for (const property of properties) validatePropertyName(property, utility);
    return Object.freeze([...new Set(properties)]);
  }
  validatePropertyName(source, utility);
  return Object.freeze([source]);
}

function parseAnimationName(source: string, utility: string): string {
  const value =
    source.startsWith("[") && source.endsWith("]")
      ? decodeArbitrary(source.slice(1, -1), utility)
      : source;
  if (value === "none") return value;
  const name = value.split(/\s+/u, 1)[0] ?? "";
  if (!/^[A-Za-z_][A-Za-z0-9_-]*$/u.test(name) || utf8Bytes(name) > MAX_MOTION_NAME_BYTES) {
    invalid("a bounded animation or keyframe name", utility);
  }
  return name;
}

function parseTime(source: string, label: string, utility: string): number {
  if (source === "initial") return 0;
  const value =
    source.startsWith("[") && source.endsWith("]")
      ? decodeArbitrary(source.slice(1, -1), utility)
      : source;
  const match = /^(\d+(?:\.\d+)?)(ms|s)?$/u.exec(value.trim());
  if (match === null) invalid(`a bounded non-negative ${label}`, utility);
  const amount = Number(match[1]);
  const milliseconds = match[2] === "s" ? amount * 1_000 : amount;
  const bound = label === "duration" ? MAX_MOTION_DURATION_MS : MAX_MOTION_DELAY_MS;
  if (!Number.isSafeInteger(milliseconds) || milliseconds < 0 || milliseconds > bound) {
    limit(`${label} milliseconds`, milliseconds);
  }
  return milliseconds;
}

function parseEasing(source: string, utility: string): MotionEasing {
  const named = source === "linear" ? source : `ease-${source}`;
  if (isMotionEasingName(named)) return named;
  if (source === "initial") return "ease";
  const value =
    source.startsWith("[") && source.endsWith("]")
      ? decodeArbitrary(source.slice(1, -1), utility)
      : source;
  const cubic = /^cubic-bezier\(([^,]+),([^,]+),([^,]+),([^)]+)\)$/u.exec(value);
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
      return Object.freeze({
        kind: "cubic-bezier",
        x1: points[0],
        y1: points[1],
        x2: points[2],
        y2: points[3],
      });
    }
    invalid("a bounded cubic-bezier easing", utility);
  }
  const steps = /^steps\((\d+)(?:,(start|end))?\)$/u.exec(value);
  if (steps !== null) {
    const count = Number(steps[1]);
    if (!Number.isSafeInteger(count) || count < 1 || count > MAX_MOTION_REPEAT) {
      limit("motion steps count", count);
    }
    return Object.freeze({ kind: "steps", count, start: steps[2] === "start" });
  }
  if (/^[A-Za-z_][A-Za-z0-9_-]*$/u.test(value) && utf8Bytes(value) <= MAX_MOTION_NAME_BYTES) {
    return Object.freeze({ kind: "unsupported", value });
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
