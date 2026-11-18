import type {
  MotionAuthoringInput,
  MotionAuthoringNativeAdapter,
  MotionCompilation,
  MotionCompiledTiming,
} from "../core/motion-authoring.ts";

/** Raw stateless motion handle exposed by the Node-API artifact. */
export interface NativeMotionAuthoringHandle {
  readonly compile: (...args: readonly unknown[]) => unknown;
}

/** Adapt one loaded native motion handle without exposing its receiver. */
export function nativeMotionAuthoring(value: unknown): MotionAuthoringNativeAdapter {
  if (!isNativeMotionAuthoring(value)) {
    throw new TypeError("native motion authoring has an invalid shape");
  }
  const compile = value.compile;
  return Object.freeze({
    compile(input: MotionAuthoringInput): MotionCompilation {
      const result = compile.call(value, input);
      if (!isMotionCompilation(result)) {
        throw new TypeError("native motion authoring returned an invalid compilation");
      }
      return normalizeMotionCompilation(result);
    },
  });
}

function normalizeMotionCompilation(value: MotionCompilation): MotionCompilation {
  return {
    ...value,
    transitions: value.transitions.map((transition) => ({
      ...transition,
      timing: normalizeMotionTiming(transition.timing),
    })),
    animations: value.animations.map((animation) => ({
      ...animation,
      timing: normalizeMotionTiming(animation.timing),
    })),
  };
}

function normalizeMotionTiming(value: MotionCompiledTiming): MotionCompiledTiming {
  return {
    ...value,
    cubicBezier: value.cubicBezier ?? null,
    steps: value.steps ?? null,
    repeat: value.repeat ?? null,
  };
}

function isMotionCompilation(value: unknown): value is MotionCompilation {
  if (value === null || typeof value !== "object") return false;
  if (!("policy" in value) || typeof value.policy !== "string") return false;
  return (
    "transitions" in value &&
    Array.isArray(value.transitions) &&
    "keyframes" in value &&
    Array.isArray(value.keyframes) &&
    "animations" in value &&
    Array.isArray(value.animations) &&
    "diagnostics" in value &&
    Array.isArray(value.diagnostics)
  );
}

export function isNativeMotionAuthoring(value: unknown): value is NativeMotionAuthoringHandle {
  return (
    value !== null &&
    typeof value === "object" &&
    "compile" in value &&
    typeof value.compile === "function"
  );
}
