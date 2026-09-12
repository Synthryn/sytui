import { motionAuthoringInput, motionPolicy, type MotionPolicy } from "./utility-motion.ts";
import type { MotionAuthoringNativeAdapter, MotionCompilation } from "./motion-authoring.ts";
import { StyleInputError } from "./style-validation.ts";

/** Lower active motion utility tokens through one native, clock-free adapter. */
export function compileMotionArtifact(
  utilities: readonly string[],
  reducedMotion: boolean,
  adapter: MotionAuthoringNativeAdapter | undefined,
): MotionCompilation | null {
  if (utilities.length === 0) return null;
  if (adapter === undefined) {
    throw new StyleInputError(
      "SYTUI_REQUIRED_FEATURE_UNAVAILABLE",
      "a native motion authoring adapter",
      utilities.join(" "),
      "pass a native motion authoring adapter when creating the style compiler",
    );
  }
  const policy: MotionPolicy = motionPolicy(reducedMotion);
  const input = motionAuthoringInput(utilities, policy);
  try {
    return adapter.compile(input);
  } catch (cause: unknown) {
    const message = cause instanceof Error ? cause.message : String(cause);
    if (input.animations !== undefined && /SYTUI_MOTION_MISSING_KEYFRAMES/u.test(message)) {
      const fallback = adapter.compile({ ...input, animations: [] });
      return Object.freeze({
        ...fallback,
        diagnostics: Object.freeze([
          ...fallback.diagnostics,
          Object.freeze({
            code: "SYTUI_MOTION_MISSING_KEYFRAMES",
            property: null,
            detail: "named animation utility has no admitted keyframe set",
          }),
        ]),
      });
    }
    if (/SYTUI_MOTION_(?:UNKNOWN|UNSUPPORTED)_PROPERTY/u.test(message)) {
      throw new StyleInputError(
        "SYTUI_STYLE_UNSUPPORTED_PROPERTY",
        "a supported typed motion property",
        utilities.join(" "),
        "remove the unsupported motion property or provide a supported native catalog entry",
      );
    }
    throw cause;
  }
}
