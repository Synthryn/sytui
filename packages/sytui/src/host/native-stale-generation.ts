const STALE_GENERATION_CODE = "SYTUI_NAPI_STALE_GENERATION";

/**
 * Whether the native session refused a terminal control because a resize moved the terminal to
 * a new generation while the control waited. The terminal is the same one: asking again is safe.
 */
export function isStaleGenerationRefusal(cause: unknown): boolean {
  return cause instanceof Error && cause.message.startsWith(STALE_GENERATION_CODE);
}
