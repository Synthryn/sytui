import { loadNativeTextWrap } from "@sytui/host-node";
import type { TextWrapProvider } from "@sytui/jsx";

/** The loaded native artifact's real Rust wrapping; tests that need word breaks use it. */
export const nativeTextWrap: TextWrapProvider = (() => {
  const provider = loadNativeTextWrap();
  if (provider === undefined) throw new Error("the native artifact must export text wrapping");
  return provider;
})();
