import { createElement } from "./elements.ts";
import type { UIChild, UIElement } from "./types.ts";

/** Display-only content selected by the Rust cell backend in the parent's content box. */
export function CellFallback(props: { readonly children?: UIChild }): UIElement {
  return createElement("view", { cellFallback: true }, props.children);
}
