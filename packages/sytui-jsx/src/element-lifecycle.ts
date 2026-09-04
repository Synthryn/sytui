import type { UIElement } from "./types.ts";

interface ElementUnmountMetadata {
  readonly invoke: () => void;
}

const metadataByElement = new WeakMap<UIElement, ElementUnmountMetadata>();

/** Retain one idempotent cleanup callback on an element outside serialized props. */
export function retainElementUnmount(element: UIElement, cleanup: () => void): UIElement {
  if (typeof cleanup !== "function") throw new TypeError("element cleanup must be a function");
  let invoked = false;
  metadataByElement.set(element, {
    invoke: (): void => {
      if (invoked) return;
      invoked = true;
      cleanup();
    },
  });
  return element;
}

/** Preserve cleanup metadata when a renderer clones an element. */
export function copyElementUnmountMetadata(source: UIElement, target: UIElement): UIElement {
  const metadata = metadataByElement.get(source);
  if (metadata !== undefined) metadataByElement.set(target, metadata);
  return target;
}

/** Invoke an element cleanup callback retained by a component adapter. */
export function unmountElement(element: UIElement): void {
  metadataByElement.get(element)?.invoke();
}

export function unmountReplacedElements<
  ElementRecord extends { readonly element: UIElement; readonly handle: unknown },
>(
  previous: ReadonlyMap<string, ElementRecord>,
  next: ReadonlyMap<string, ElementRecord>,
  onUnmount?: (identity: string, record: ElementRecord) => void,
): void {
  for (const [identity, record] of [...previous].toReversed()) {
    const replacement = next.get(identity);
    if (replacement === undefined || replacement.handle !== record.handle) {
      unmountElement(record.element);
      onUnmount?.(identity, record);
    }
  }
}

export function unmountRecords<ElementRecord extends { readonly element: UIElement }>(
  records: Iterable<ElementRecord>,
  onUnmount?: (record: ElementRecord) => void,
): void {
  for (const record of records) {
    unmountElement(record.element);
    onUnmount?.(record);
  }
}
