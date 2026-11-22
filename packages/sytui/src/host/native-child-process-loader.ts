import type { ChildProcessProvider } from "../jsx/index.ts";

import { loadNativeBinding } from "./native-loader.ts";
import { NativeLoaderError } from "./native-loader-error.ts";

/**
 * The loaded native artifact's child-process host, or `undefined` when no usable artifact exists
 * for this platform or the artifact predates it. Hosts put the result in
 * `RenderContext.childProcess`; a hosted `TerminalSurface` then fails closed with
 * `ChildProcessUnavailableError` instead of running the child anywhere else.
 */
export function loadNativeChildProcess(): ChildProcessProvider | undefined {
  try {
    return loadNativeBinding().childProcess;
  } catch (cause: unknown) {
    if (cause instanceof NativeLoaderError) return undefined;
    throw cause;
  }
}
