import type { SytuiInputKeyEvent } from "./public-types.ts";

export function supportedControllerInputModifiers(
  modifiers: SytuiInputKeyEvent["modifiers"],
): readonly ("alt" | "control" | "meta" | "shift")[] | null {
  const supported = modifiers.filter((modifier) => modifier !== "super" && modifier !== "hyper");
  if (supported.length !== modifiers.length) return null;
  return supported.map((modifier) => (modifier === "ctrl" ? "control" : modifier));
}
