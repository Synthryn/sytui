import { cloneElement, type ReactElement } from "react";

/**
 * The builder caches the node of every item object. `dependencies` (values the item content
 * reads besides the item) invalidate that cache: nodes built under one `deps` array are stale
 * once `box` holds another. `box` belongs to the collection root, `deps` to the build.
 */
export interface Invalidation {
  readonly box: { current: readonly unknown[] };
  readonly deps: readonly unknown[];
}

// Keyed by the props object of the element the node is built from: `getCollectionNode` receives
// only props, and a marker prop would leak into the rendered item.
const stamped = new WeakMap<object, Invalidation>();

export function invalidationOf(props: object): Invalidation | undefined {
  return stamped.get(props);
}

/** A copy of `element` whose node is invalidated with `invalidation`. */
export function stampElement(element: ReactElement, invalidation: Invalidation): ReactElement {
  const copy = cloneElement(element);
  const props: unknown = copy.props;
  if (typeof props === "object" && props !== null) stamped.set(props, invalidation);
  return copy;
}

/** The node's `shouldInvalidate` for the dependencies stamped on its element, if any. */
export function shouldInvalidateFor(props: object): (() => boolean) | undefined {
  const invalidation = stamped.get(props);
  return invalidation === undefined
    ? undefined
    : () => invalidation.box.current !== invalidation.deps;
}
