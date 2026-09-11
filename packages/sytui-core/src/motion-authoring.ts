import type { MotionPolicy } from "./utility-motion.ts";

export type { MotionPolicy } from "./utility-motion.ts";

/** A canonical property name or stable StyleIR property identifier. */
export type MotionPropertyReference =
  | string
  | number
  | Readonly<{ readonly name?: string; readonly id?: number }>;

/** The complete bounded StyleValue shape accepted by native motion admission. */
export type MotionStyleValue =
  | Readonly<{ readonly kind: "boolean"; readonly value: boolean }>
  | Readonly<{ readonly kind: "integer"; readonly value: string | number }>
  | Readonly<{
      readonly kind: "fixed-point";
      readonly raw: string | number;
      readonly scale: number;
    }>
  | Readonly<{
      readonly kind: "fraction";
      readonly numerator: string | number;
      readonly denominator: string | number;
    }>
  | Readonly<{ readonly kind: "length"; readonly value: MotionLengthValue }>
  | Readonly<{ readonly kind: "color"; readonly value: MotionColorValue }>
  | Readonly<{ readonly kind: "semantic-color"; readonly value: MotionSemanticColor }>
  | Readonly<{ readonly kind: "text"; readonly value: string }>
  | Readonly<{ readonly kind: "bytes"; readonly value: readonly number[] | Uint8Array }>
  | Readonly<{ readonly kind: "enum"; readonly value: string }>;

export type MotionLengthValue =
  | Readonly<{ readonly kind: "fixed" | "percent"; readonly value: number }>
  | Readonly<{ readonly kind: "auto" }>
  | Readonly<{ readonly kind: "flex"; readonly grow: number; readonly shrink: number }>;

export type MotionColorValue = Readonly<{
  readonly red: number;
  readonly green: number;
  readonly blue: number;
  readonly alpha?: number;
}>;

export type MotionSemanticColor =
  | "terminal-default"
  | Readonly<{ readonly kind: "token"; readonly name: string }>
  | Readonly<{ readonly kind: "rgba" } & MotionColorValue>;

export type MotionEasing =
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

/** Timing metadata retained by the Rust motion compiler. */
export interface MotionTimingInput {
  readonly durationMs?: number;
  readonly delayMs?: number;
  readonly easing?: MotionEasing;
  readonly repeat?: number | "infinite";
  readonly fill?: "none" | "backwards" | "forwards" | "both";
  readonly direction?: "normal" | "reverse" | "alternate" | "alternate-reverse";
  readonly playState?: "running" | "paused";
}

export interface MotionTransitionInput {
  readonly properties: readonly MotionPropertyReference[];
  readonly timing?: MotionTimingInput;
}

export interface MotionValueInput {
  readonly property: MotionPropertyReference;
  readonly value: MotionStyleValue;
}

export interface MotionKeyframeInput {
  readonly offset: number;
  readonly declarations: readonly MotionValueInput[];
}

export interface MotionKeyframesInput {
  readonly name: string;
  readonly frames: readonly MotionKeyframeInput[];
}

export interface MotionAnimationInput {
  readonly name: string;
  readonly timing?: MotionTimingInput;
}

/** Bounded declaration record forwarded without TypeScript semantic lowering. */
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

export interface MotionCompiledValue {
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

export interface MotionCompiledLength {
  readonly kind: string;
  readonly value: number | null;
  readonly grow: number | null;
  readonly shrink: number | null;
}

export interface MotionCompiledColor {
  readonly red: number;
  readonly green: number;
  readonly blue: number;
  readonly alpha: number;
}

export interface MotionCompiledSemanticColor {
  readonly kind: string;
  readonly name: string | null;
}

export interface MotionCompiledDiagnostic {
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

export interface MotionCompiledCubicBezier {
  readonly x1: number;
  readonly y1: number;
  readonly x2: number;
  readonly y2: number;
}

export interface MotionCompiledSteps {
  readonly count: number;
  readonly start: boolean;
}

export interface MotionCompiledTransition {
  readonly properties: readonly MotionCompiledProperty[];
  readonly timing: MotionCompiledTiming;
  readonly status: "enabled" | "simplified" | "disabled";
  readonly diagnostics: readonly MotionCompiledDiagnostic[];
}

export interface MotionCompiledKeyframe {
  readonly offset: number;
  readonly declarations: readonly MotionCompiledValue[];
}

export interface MotionCompiledKeyframes {
  readonly name: string;
  readonly frames: readonly MotionCompiledKeyframe[];
  readonly properties: readonly MotionCompiledProperty[];
  readonly diagnostics: readonly MotionCompiledDiagnostic[];
}

export interface MotionCompiledAnimation {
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

/** Narrow adapter implemented by the Node-API host. */
export interface MotionAuthoringNativeAdapter {
  readonly compile: (input: MotionAuthoringInput) => MotionCompilation;
}

export interface MotionAuthoring {
  readonly compile: (input?: MotionAuthoringInput) => MotionCompilation;
}

/** Forward bounded declarations to the Rust-owned motion admission boundary. */
export function createMotionAuthoring(adapter: MotionAuthoringNativeAdapter): MotionAuthoring {
  if (adapter === null || typeof adapter !== "object" || typeof adapter.compile !== "function") {
    throw new TypeError("motion authoring adapter has an invalid shape");
  }
  return Object.freeze({
    compile: (input: MotionAuthoringInput = {}): MotionCompilation => adapter.compile(input),
  });
}
