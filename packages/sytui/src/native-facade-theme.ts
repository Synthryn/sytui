import { type StyleEnvironment, type StyleTheme } from "@sytui/core";
import { projectNativeTree } from "@sytui/jsx";

import type { UIElement, UIViewport } from "./public-types.ts";
import { lowerNativeElement } from "./native-facade-input.ts";

/**
 * Resolve semantic glyphs before a public tree crosses into the native
 * retained scene. Native nodes retain display text, not theme registries.
 */
export function projectNativeRoot(
  element: UIElement,
  theme: StyleTheme,
  styleEnvironment: StyleEnvironment,
  viewport: UIViewport,
): UIElement {
  const projected = projectNativeTree(element, theme, styleEnvironment, viewport);
  return projected.kind === "text" && projected.children.length === 0
    ? projected
    : lowerNativeElement(projected);
}
