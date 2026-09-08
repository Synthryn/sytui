import type { UIElement } from "./types.ts";

interface ElementUnmountMetadata {
  readonly invoke: () => void;
}

interface PendingElementUnmount {
  readonly identity: string;
  readonly element: UIElement;
  readonly report: (cause: unknown) => void;
}

export type ElementUnmountQueue = Map<UIElement, PendingElementUnmount>;

const metadataByElement = new WeakMap<UIElement, ElementUnmountMetadata>();

/** Retain idempotent cleanup callbacks on an element outside serialized props. */
export function retainElementUnmount(element: UIElement, cleanup: () => void): UIElement {
  if (typeof cleanup !== "function") throw new TypeError("element cleanup must be a function");
  let invoked = false;
  const metadata: ElementUnmountMetadata = {
    invoke: (): void => {
      if (invoked) return;
      cleanup();
      invoked = true;
    },
  };
  const previous = metadataByElement.get(element);
  metadataByElement.set(
    element,
    previous === undefined ? metadata : composeElementUnmountMetadata(previous, metadata),
  );
  return element;
}

/** Preserve cleanup metadata when a renderer clones an element. */
export function copyElementUnmountMetadata(source: UIElement, target: UIElement): UIElement {
  const metadata = metadataByElement.get(source);
  const targetMetadata = metadataByElement.get(target);
  if (metadata !== undefined && targetMetadata !== metadata) {
    metadataByElement.set(
      target,
      targetMetadata === undefined
        ? metadata
        : composeElementUnmountMetadata(metadata, targetMetadata),
    );
  }
  return target;
}

function composeElementUnmountMetadata(
  first: ElementUnmountMetadata,
  second: ElementUnmountMetadata,
): ElementUnmountMetadata {
  return {
    invoke: (): void => {
      const failures: unknown[] = [];
      try {
        first.invoke();
      } catch (cause: unknown) {
        failures.push(cause);
      }
      try {
        second.invoke();
      } catch (cause: unknown) {
        failures.push(cause);
      }
      if (failures.length === 1) throw failures[0];
      if (failures.length > 1) throw new AggregateError(failures, "element cleanup failed");
    },
  };
}

/** Invoke an element cleanup callback retained by a component adapter. */
export function unmountElement(element: UIElement): void {
  metadataByElement.get(element)?.invoke();
}

export function retryPendingElementUnmounts(pendingUnmounts: ElementUnmountQueue): void {
  const pending = [...pendingUnmounts.values()];
  pendingUnmounts.clear();
  for (const record of pending) {
    try {
      unmountElement(record.element);
    } catch (cause: unknown) {
      pendingUnmounts.set(record.element, record);
      record.report(cause);
    }
  }
}

export function unmountReplacedElements<
  ElementRecord extends { readonly element: UIElement; readonly handle: unknown },
>(
  previous: ReadonlyMap<string, ElementRecord>,
  next: ReadonlyMap<string, ElementRecord>,
  pendingUnmounts: ElementUnmountQueue,
  onUnmount?: (identity: string, record: ElementRecord) => void,
  onError?: (identity: string, record: ElementRecord, cause: unknown) => void,
  shouldUnmount?: (identity: string, previous: ElementRecord, next: ElementRecord) => boolean,
): void {
  for (const [identity, record] of [...previous].toReversed()) {
    const replacement = next.get(identity);
    if (
      replacement === undefined ||
      (replacement.handle !== record.handle &&
        (shouldUnmount?.(identity, record, replacement) ?? true))
    ) {
      try {
        unmountElement(record.element);
      } catch (cause: unknown) {
        rememberPendingElementUnmount(pendingUnmounts, identity, record.element, (error) =>
          onError?.(identity, record, error),
        );
        onError?.(identity, record, cause);
      }
      onUnmount?.(identity, record);
    }
  }
}

export function unmountRecords<
  ElementRecord extends { readonly element: UIElement; readonly identity: string },
>(
  records: Iterable<ElementRecord>,
  pendingUnmounts: ElementUnmountQueue,
  onUnmount?: (record: ElementRecord) => void,
  onError?: (record: ElementRecord, cause: unknown) => void,
): void {
  for (const record of [...records].toReversed()) {
    try {
      unmountElement(record.element);
    } catch (cause: unknown) {
      rememberPendingElementUnmount(pendingUnmounts, record.identity, record.element, (error) =>
        onError?.(record, error),
      );
      onError?.(record, cause);
    }
    onUnmount?.(record);
  }
}

function rememberPendingElementUnmount(
  pendingUnmounts: ElementUnmountQueue,
  identity: string,
  element: UIElement,
  report: (cause: unknown) => void,
): void {
  if (pendingUnmounts.has(element)) return;
  pendingUnmounts.set(element, { identity, element, report });
}
