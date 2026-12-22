import type { StyleInitialValue, StylePropertyReference } from "./style-registry.ts";

type MotionPolicy = "full" | "reduced" | "disabled";

export const MAX_MOTION_DURATION_MS = 32_768;
export const MAX_MOTION_DELAY_MS = 32_768;
export const MAX_MOTION_REPEAT = 32_768;

export type MotionStyleValue = Exclude<StyleInitialValue, { readonly kind: "gradient" | "shadow" }>;

type MotionEasing =
  | "linear"
  | "ease"
  | "ease-in"
  | "ease-out"
  | "ease-in-out"
  | "step-start"
  | "step-end"
  | Readonly<{
      readonly kind: "cubic-bezier";
      readonly x1: number;
      readonly y1: number;
      readonly x2: number;
      readonly y2: number;
    }>
  | Readonly<{ readonly kind: "steps"; readonly count: number; readonly start: boolean }>;

interface MotionTimingInput {
  readonly durationMs?: number;
  readonly delayMs?: number;
  readonly easing?: MotionEasing;
  readonly repeat?: number | "infinite";
  readonly fill?: "none" | "backwards" | "forwards" | "both";
  readonly direction?: "normal" | "reverse" | "alternate" | "alternate-reverse";
  readonly playState?: "running" | "paused";
}

interface MotionTransitionInput {
  readonly properties: readonly StylePropertyReference[];
  readonly timing?: MotionTimingInput;
}

interface MotionValueInput {
  readonly property: StylePropertyReference;
  readonly value: MotionStyleValue;
}

interface MotionKeyframeInput {
  readonly offset: number;
  readonly declarations: readonly MotionValueInput[];
}

interface MotionKeyframesInput {
  readonly name: string;
  readonly frames: readonly MotionKeyframeInput[];
}

interface MotionAnimationInput {
  readonly name: string;
  readonly timing?: MotionTimingInput;
}

export interface MotionAuthoringInput {
  readonly policy?: MotionPolicy;
  readonly transitions?: readonly MotionTransitionInput[];
  readonly keyframes?: readonly MotionKeyframesInput[];
  readonly animations?: readonly MotionAnimationInput[];
}

export interface MotionCompiledProperty {
  readonly id: number;
  readonly name: string;
  readonly mode: "interpolated" | "discrete";
  readonly valueKind: string;
  readonly invalidation: string;
}

interface MotionCompiledValue {
  readonly property: MotionCompiledProperty;
  readonly kind: string;
  readonly boolean: boolean | null;
  readonly integer: string | null;
  readonly raw: string | null;
  readonly scale: number | null;
  readonly numerator: string | null;
  readonly denominator: string | null;
  readonly length: MotionCompiledLength | null;
  readonly color: MotionCompiledColor | null;
  readonly semanticColor: MotionCompiledSemanticColor | null;
  readonly text: string | null;
  readonly bytes: readonly number[] | null;
  readonly enumeration: string | null;
}

interface MotionCompiledLength {
  readonly kind: string;
  readonly value: number | null;
  readonly grow: number | null;
  readonly shrink: number | null;
}

interface MotionCompiledColor {
  readonly red: number;
  readonly green: number;
  readonly blue: number;
  readonly alpha: number;
}

interface MotionCompiledSemanticColor {
  readonly kind: string;
  readonly name: string | null;
  readonly index: number | null;
}

interface MotionCompiledDiagnostic {
  readonly code: string;
  readonly property: string | null;
  readonly detail: string;
}

export interface MotionCompiledTiming {
  readonly durationMs: number;
  readonly delayMs: number;
  readonly easing: string;
  readonly cubicBezier: MotionCompiledCubicBezier | null;
  readonly steps: MotionCompiledSteps | null;
  readonly repeat: number | null;
  readonly infinite: boolean;
  readonly fill: string;
  readonly direction: string;
  readonly playState: string;
}

interface MotionCompiledCubicBezier {
  readonly x1: number;
  readonly y1: number;
  readonly x2: number;
  readonly y2: number;
}

interface MotionCompiledSteps {
  readonly count: number;
  readonly start: boolean;
}

interface MotionCompiledTransition {
  readonly properties: readonly MotionCompiledProperty[];
  readonly timing: MotionCompiledTiming;
  readonly status: "enabled" | "simplified" | "disabled";
  readonly diagnostics: readonly MotionCompiledDiagnostic[];
}

interface MotionCompiledKeyframe {
  readonly offset: number;
  readonly declarations: readonly MotionCompiledValue[];
}

interface MotionCompiledKeyframes {
  readonly name: string;
  readonly frames: readonly MotionCompiledKeyframe[];
  readonly properties: readonly MotionCompiledProperty[];
  readonly diagnostics: readonly MotionCompiledDiagnostic[];
}

interface MotionCompiledAnimation {
  readonly name: string;
  readonly timing: MotionCompiledTiming;
  readonly status: "enabled" | "simplified" | "disabled";
  readonly keyframes: MotionCompiledKeyframes;
  readonly diagnostics: readonly MotionCompiledDiagnostic[];
}

export interface MotionCompilation {
  readonly policy: MotionPolicy;
  readonly transitions: readonly MotionCompiledTransition[];
  readonly keyframes: readonly MotionCompiledKeyframes[];
  readonly animations: readonly MotionCompiledAnimation[];
  readonly diagnostics: readonly MotionCompiledDiagnostic[];
}

export interface MotionAuthoringNativeAdapter {
  readonly compile: (input: MotionAuthoringInput) => MotionCompilation;
}

export interface MotionAuthoring {
  readonly compile: (input?: MotionAuthoringInput) => MotionCompilation;
}

export function createMotionAuthoring(adapter: MotionAuthoringNativeAdapter): MotionAuthoring {
  if (adapter === null || typeof adapter !== "object" || typeof adapter.compile !== "function") {
    throw new TypeError("motion authoring adapter has an invalid shape");
  }
  return Object.freeze({
    compile: (input: MotionAuthoringInput = {}): MotionCompilation => adapter.compile(input),
  });
}
