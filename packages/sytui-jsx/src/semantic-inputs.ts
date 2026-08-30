import type { UIElement } from "./types.ts";

interface InputNodeDraft {
  readonly element: UIElement;
  readonly id: string;
  readonly node: { readonly props: { readonly kind: string } };
}

export function inputNodeIdsFor(drafts: readonly InputNodeDraft[]): ReadonlyMap<UIElement, string> {
  const ids = new Map<UIElement, string>();
  for (const draft of drafts) {
    if (draft.node.props.kind !== "input") continue;
    ids.set(draft.element, draft.id);
  }
  return ids;
}
