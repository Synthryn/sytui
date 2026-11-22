import type { MarkupProvider } from "../jsx/index.ts";

import { loadNativeBinding } from "./native-loader.ts";
import { NativeLoaderError } from "./native-loader-error.ts";

/**
 * The loaded native artifact's Rust-canonical Markdown parsing and highlighting, or `undefined`
 * when no usable artifact exists for this platform or the artifact predates them. Hosts put the
 * result in `RenderContext.markup`; `Markdown` and `CodeBlock` then fail closed with
 * `MarkupUnavailableError` instead of parsing in JavaScript.
 */
export function loadNativeMarkup(): MarkupProvider | undefined {
  try {
    return loadNativeBinding().markup;
  } catch (cause: unknown) {
    if (cause instanceof NativeLoaderError) return undefined;
    throw cause;
  }
}
