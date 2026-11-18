import {
  createMotionAuthoring,
  type MotionAuthoring,
  type MotionAuthoringNativeAdapter,
} from "../core/motion-authoring.ts";

import { loadNativeBinding, NativeLoaderError, type NativeLoaderOptions } from "./native.ts";
import {
  isNativeMotionAuthoring,
  nativeMotionAuthoring as adaptNativeMotionAuthoring,
} from "./native-motion-private.ts";

const freeze = Object.freeze;

export type NativeMotionAuthoringOptions = NativeLoaderOptions;

/** Create a typed motion authoring facade backed by Rust admission. */
export function createNativeMotionAuthoring(
  options: NativeMotionAuthoringOptions = {},
): MotionAuthoring {
  const binding = loadNativeBinding(options);
  const constructor = binding.NativeMotionAuthoring;
  if (constructor === undefined) {
    throw new NativeLoaderError(
      "SYTUI_NATIVE_API_UNSUPPORTED",
      "the loaded native artifact does not expose bounded motion authoring",
    );
  }
  return createMotionAuthoring(nativeMotionAuthoring(new constructor()));
}

/** Adapt a loaded native motion handle without adding semantic compilation. */
export function nativeMotionAuthoring(value: unknown): MotionAuthoringNativeAdapter {
  if (!isNativeMotionAuthoring(value)) {
    throw new NativeLoaderError(
      "SYTUI_NATIVE_ARTIFACT_INVALID",
      "the native motion authoring handle has an invalid shape",
    );
  }
  return freeze(adaptNativeMotionAuthoring(value));
}
