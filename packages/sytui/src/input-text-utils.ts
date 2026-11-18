import type { SytuiInputKeyEvent } from "./public-types.ts";

export function isPrintableControllerKey(value: string): boolean {
  if (value.length === 0 || !value.isWellFormed()) return false;
  let hasNonAscii = false;
  for (const character of value) {
    const codePoint = character.codePointAt(0) ?? 0;
    if (codePoint < 0x20 || (codePoint >= 0x7f && codePoint <= 0x9f)) return false;
    if (codePoint > 0x7f) hasNonAscii = true;
  }
  return value.length === 1 || hasNonAscii;
}

export function supportedControllerInputModifiers(
  modifiers: SytuiInputKeyEvent["modifiers"],
): readonly ("alt" | "control" | "meta" | "shift")[] | null {
  const supported = modifiers.filter((modifier) => modifier !== "super" && modifier !== "hyper");
  if (supported.length !== modifiers.length) return null;
  return supported.map((modifier) => (modifier === "ctrl" ? "control" : modifier));
}

