import type { UIElement } from "./types.ts";

/**
 * Opaque callbacks retained beside an element rather than serialized into its
 * terminal-safe props. Hosts use this structural contract for interaction and
 * state subscriptions without importing a component package.
 */
export interface UIElementLifecycleMetadata {
  readonly onFocus?: () => void;
  readonly onBlur?: () => void;
  readonly onPointerEnter?: () => void;
  readonly onPointerLeave?: () => void;
  readonly subscribe?: (listener: () => void) => () => void;
  readonly dispose?: () => void;
}

interface ElementLifecycleRecord {
  readonly source: UIElementLifecycleMetadata;
  readonly metadata: UIElementLifecycleMetadata;
  disposed: boolean;
  disposing: boolean;
}

interface ElementUnmountMetadata {
  readonly invoke: () => void;
}

const metadataByElement = new WeakMap<UIElement, ElementUnmountMetadata>();
const lifecycleByElement = new WeakMap<UIElement, ElementLifecycleRecord>();

/** Retain host-only interaction hooks and subscriptions beside an element. */
export function retainElementLifecycle(
  element: UIElement,
  metadata: UIElementLifecycleMetadata,
): UIElement {
  const source = validateElementLifecycleMetadata(metadata);
  const record: ElementLifecycleRecord = {
    source,
    metadata: Object.freeze({
      ...(source.onBlur === undefined ? {} : { onBlur: () => invokeHook(record, "onBlur") }),
      ...(source.onFocus === undefined ? {} : { onFocus: () => invokeHook(record, "onFocus") }),
      ...(source.onPointerEnter === undefined
        ? {}
        : { onPointerEnter: () => invokeHook(record, "onPointerEnter") }),
      ...(source.onPointerLeave === undefined
        ? {}
        : { onPointerLeave: () => invokeHook(record, "onPointerLeave") }),
      ...(source.subscribe === undefined
        ? {}
        : {
            subscribe: (listener: () => void): (() => void) => {
              if (record.disposed || record.disposing) return () => undefined;
              const unsubscribe = source.subscribe?.(listener);
              if (typeof unsubscribe !== "function") {
                throw new TypeError("element lifecycle subscribe must return a function");
              }
              let unsubscribed = false;
              return (): void => {
                if (unsubscribed) return;
                unsubscribed = true;
                unsubscribe();
              };
            },
          }),
      ...(source.dispose === undefined
        ? {}
        : { dispose: () => disposeElementLifecycleRecord(record) }),
    }),
    disposed: false,
    disposing: false,
  };
  lifecycleByElement.set(element, record);
  retainElementUnmount(element, () => disposeElementLifecycleRecord(record));
  return element;
}

/** Preserve retained lifecycle metadata through a renderer-owned element clone. */
export function copyElementLifecycleMetadata(source: UIElement, target: UIElement): UIElement {
  const record = lifecycleByElement.get(source);
  if (record === undefined || record.disposed || record.disposing || lifecycleByElement.has(target))
    return target;
  lifecycleByElement.set(target, record);
  retainElementUnmount(target, () => disposeElementLifecycleRecord(record));
  return target;
}

/** Read active host-only lifecycle metadata from an element. */
export function elementLifecycleMetadataFor(
  element: UIElement,
): UIElementLifecycleMetadata | undefined {
  const record = lifecycleByElement.get(element);
  return record === undefined || record.disposed ? undefined : record.metadata;
}

/** Dispose an element's retained lifecycle metadata without touching props. */
export function disposeElementLifecycle(element: UIElement): void {
  const record = lifecycleByElement.get(element);
  if (record !== undefined) disposeElementLifecycleRecord(record);
}

function invokeHook(
  record: ElementLifecycleRecord,
  hook: "onFocus" | "onBlur" | "onPointerEnter" | "onPointerLeave",
): void {
  if (record.disposed || record.disposing) return;
  record.source[hook]?.();
}

function disposeElementLifecycleRecord(record: ElementLifecycleRecord): void {
  if (record.disposed || record.disposing) return;
  record.disposing = true;
  try {
    record.source.dispose?.();
    record.disposed = true;
  } finally {
    record.disposing = false;
  }
}

function validateElementLifecycleMetadata(
  metadata: UIElementLifecycleMetadata,
): UIElementLifecycleMetadata {
  if (metadata === null || typeof metadata !== "object") {
    throw new TypeError("element lifecycle metadata must be an object");
  }
  for (const name of [
    "onFocus",
    "onBlur",
    "onPointerEnter",
    "onPointerLeave",
    "subscribe",
    "dispose",
  ] as const) {
    const callback = metadata[name];
    if (callback !== undefined && typeof callback !== "function") {
      throw new TypeError(`element lifecycle ${name} must be a function`);
    }
  }
  return metadata;
}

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
