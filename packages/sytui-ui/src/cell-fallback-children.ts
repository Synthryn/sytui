import { CellFallback, type UIElement } from "@sytui/jsx";

/** Validate an author cell-fallback subtree and wrap it in the engine's display-only container. */
export function authoredFallbackChildren(
  value: UIElement | readonly UIElement[] | undefined,
  owner: string,
): readonly UIElement[] {
  if (value === undefined) return [];
  const candidates: readonly unknown[] = Array.isArray(value) ? value : [value];
  const authored = candidates.filter(
    (item): item is UIElement => item !== null && typeof item === "object" && "kind" in item,
  );
  if (authored.length !== candidates.length) {
    throw new TypeError(`${owner} cellFallback must be a UIElement or an array of UIElements`);
  }
  return authored.length === 0 ? [] : [CellFallback({ children: authored })];
}
