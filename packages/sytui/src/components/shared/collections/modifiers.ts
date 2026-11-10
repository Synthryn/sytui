/** Ctrl, or Meta/Super where a terminal reports them: the "command" modifier (Ctrl+A). */
export function hasPrimaryModifier(modifiers: readonly string[]): boolean {
  return modifiers.some((name) => name === "ctrl" || name === "meta" || name === "super");
}

/**
 * Moves focus or toggles without replacing the selection (RAC's non-contiguous modifier): Ctrl,
 * or Alt where the terminal's Option key is how a Mac user holds it.
 */
export function hasNonContiguousModifier(modifiers: readonly string[]): boolean {
  return modifiers.some((name) => name === "ctrl" || name === "alt");
}
