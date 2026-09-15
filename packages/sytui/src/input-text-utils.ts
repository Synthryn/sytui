import type { SytuiInputKeyEvent } from "./public-types.ts";

export function isPrintableControllerKey(value: string): boolean {
  if (value.length === 0 || !isWellFormedUtf16(value)) return false;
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

export function isWellFormedUtf16(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    const codeUnit = value.charCodeAt(index);
    if (codeUnit >= 0xd800 && codeUnit <= 0xdbff) {
      if (index + 1 >= value.length) return false;
      const next = value.charCodeAt(index + 1);
      if (next < 0xdc00 || next > 0xdfff) return false;
      index += 1;
    } else if (codeUnit >= 0xdc00 && codeUnit <= 0xdfff) {
      return false;
    }
  }
  return true;
}
