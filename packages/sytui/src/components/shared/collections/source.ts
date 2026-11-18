import { useMemo, useRef, type ReactNode } from "react";
import type { ListProps } from "react-stately";
import type { Invalidation } from "./invalidation.ts";
import { resolveCollectionChildren, wrapRenderer } from "./resolve-children.ts";

export interface CollectionSourceProps<Item> {
  /** Static collection elements, or a render function for `items`. */
  children?: ReactNode | ((item: Item) => ReactNode);
  items?: Iterable<Item> | undefined;
  /**
   * Values the render function reads besides the item (a theme, a flag). A built item is cached
   * per item object; a change in any of these values rebuilds every item.
   */
  dependencies?: readonly unknown[] | undefined;
}

/** What the react-stately state hooks (`useListState`, `useTreeState`, ...) take as `children` and `items`. */
export interface CollectionSource<Item> {
  children: NonNullable<ListProps<Item>["children"]>;
  items?: Iterable<Item>;
}

const NONE: readonly unknown[] = [];

function sameValues(a: readonly unknown[], b: readonly unknown[]): boolean {
  return a.length === b.length && a.every((value, index) => Object.is(value, b[index]));
}

/**
 * The `children` and `items` to give a state hook for the collection props of a component:
 * pure wrapper item types are expanded (`resolveCollectionChildren`), `dependencies` invalidate
 * the item cache, and the result is stable while the props are. Memoized on `children`,
 * `items` and the dependency values.
 */
export function useCollectionSource<Item>(
  props: CollectionSourceProps<Item>,
): CollectionSource<Item> {
  const { children, items, dependencies } = props;
  const box = useRef<readonly unknown[]>(NONE);
  // The dependency array is usually written inline: compare by value, keep the first identity.
  const last = useRef<readonly unknown[] | undefined>(dependencies);
  if (
    dependencies !== undefined &&
    (last.current === undefined || !sameValues(last.current, dependencies))
  ) {
    last.current = dependencies;
  }
  const deps = dependencies === undefined ? undefined : last.current;
  return useMemo(() => {
    let invalidation: Invalidation | undefined;
    if (deps !== undefined) {
      box.current = deps;
      invalidation = { box, deps };
    }
    const resolved =
      typeof children === "function"
        ? wrapRenderer(children, invalidation)
        : resolveCollectionChildren(children, invalidation);
    return {
      // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- the resolved tree holds only collection elements; stately's `ItemElement` type cannot express that
      children: resolved as NonNullable<ListProps<Item>["children"]>,
      ...(items === undefined ? {} : { items }),
    };
  }, [children, items, deps]);
}
