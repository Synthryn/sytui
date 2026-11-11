import type { UIElement, UIKey } from "./types.ts";

/** Non-serialized invoker data retained on UI-authored overlay elements. */
export interface UIOverlayInvokerMetadata {
  readonly invokerId: UIKey;
  readonly generatedRelationship: boolean;
}

const metadataByElement = new WeakMap<UIElement, UIOverlayInvokerMetadata>();

export function retainOverlayInvokerMetadata(
  element: UIElement,
  metadata: UIOverlayInvokerMetadata,
): UIElement {
  if (element.kind !== "overlay") {
    throw new TypeError("overlay invoker metadata requires an overlay");
  }
  metadataByElement.set(element, Object.freeze({ ...metadata }));
  return element;
}

export function copyOverlayInvokerMetadata(source: UIElement, target: UIElement): UIElement {
  if (metadataByElement.has(target)) return target;
  const metadata = metadataByElement.get(source);
  if (metadata === undefined) return target;
  metadataByElement.set(target, metadata);
  return target;
}

export function overlayInvokerMetadataFor(
  element: UIElement,
): UIOverlayInvokerMetadata | undefined {
  return metadataByElement.get(element);
}
