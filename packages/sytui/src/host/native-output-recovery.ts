import { nativeFailureMessage } from "../runtime/native-safe.ts";

const OUTPUT_RECOVERING_CODE = "SYTUI_NAPI_OUTPUT_RECOVERING";

/**
 * Whether native refused a request because a write to the terminal failed and the full frame that
 * repairs the screen is not out yet. The request changed nothing and can be made again afterwards.
 * A repair that fails for good is another error.
 */
export function isNativeOutputRecovering(error: unknown): boolean {
  return nativeFailureMessage(error, "").startsWith(OUTPUT_RECOVERING_CODE);
}
