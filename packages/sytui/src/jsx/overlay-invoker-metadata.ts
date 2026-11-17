import type { UIElement, UIKey } from "./types.ts";

/** Non-serialized invoker data retained on UI-authored overlay elements. */
interface UIOverlayInvokerMetadata {
  readonly invokerId: UIKey;
  readonly generatedRelationship: boolean;
}

const metadataByElement = new WeakMap<UIElement, UIOverlayInvokerMetadata>();

export function copyOverlayInvokerMetadata(source: UIElement, target: UIElement): UIElement {
  if (metadataByElement.has(target)) return target;
  const metadata = metadataByElement.get(source);
  if (metadata === undefined) return target;
  metadataByElement.set(target, metadata);
  return target;
}
