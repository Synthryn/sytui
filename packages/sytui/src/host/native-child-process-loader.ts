import type { ChildProcessProvider } from "../jsx/index.ts";

import { loadNativeBinding } from "./native-loader.ts";
import { NativeLoaderError } from "./native-loader-error.ts";

/**
 * The native child-process host, or `undefined` without a usable artifact for this platform.
 * A `TerminalSurface` without one fails with `ChildProcessUnavailableError`.
 */
export function loadNativeChildProcess(): ChildProcessProvider | undefined {
  try {
    return loadNativeBinding().childProcess;
  } catch (cause: unknown) {
    if (cause instanceof NativeLoaderError) return undefined;
    throw cause;
  }
}
