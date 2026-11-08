import { loadNativeBinding } from "./native-loader.ts";
import { NativeLoaderError } from "./native-loader-error.ts";
import type { NativeStyleClassClassifier } from "./native-style-classes.ts";

/**
 * The loaded native artifact's per-token class classifier, or `undefined` when
 * no usable artifact exists for this platform or the artifact predates it.
 */
export function loadNativeStyleClassClassifier(): NativeStyleClassClassifier | undefined {
  try {
    return loadNativeBinding().styleClasses;
  } catch (cause: unknown) {
    if (cause instanceof NativeLoaderError) return undefined;
    throw cause;
  }
}
