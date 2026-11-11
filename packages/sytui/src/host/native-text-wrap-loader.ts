import type { TextWrapProvider } from "../jsx/index.ts";

import { loadNativeBinding } from "./native-loader.ts";
import { NativeLoaderError } from "./native-loader-error.ts";

/**
 * The loaded native artifact's Rust-canonical text wrapping, or `undefined`
 * when no usable artifact exists for this platform or the artifact predates
 * wrapping. Hosts put the result in `RenderContext.textWrap`; wrapped text then
 * fails closed with `TextWrapUnavailableError` instead of wrapping in JavaScript.
 */
export function loadNativeTextWrap(): TextWrapProvider | undefined {
  try {
    return loadNativeBinding().textWrap;
  } catch (cause: unknown) {
    if (cause instanceof NativeLoaderError) return undefined;
    throw cause;
  }
}
