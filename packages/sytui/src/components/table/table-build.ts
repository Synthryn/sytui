import type { ReactNode } from "react";
import type { Node } from "react-stately";
import {
  flattenChildren,
  resolveCollectionChildren,
  type CollectionContext,
  type CollectionNodeStatic,
  type PartialNode,
} from "../shared/collections/index.ts";
import { invalidationOf } from "../shared/collections/invalidation.ts";
import { wrapRenderer } from "../shared/collections/resolve-children.ts";

/** What react-stately's table builder passes every table element: the columns seen so far and the selection column switches. */
export interface TableBuildContext extends CollectionContext {
  columns: Node<unknown>[];
  showSelectionCheckboxes: boolean;
  selectionMode: string;
}

export function isTableContext(context: unknown): context is TableBuildContext {
  return typeof context === "object" && context !== null && "columns" in context;
}

/** What `Column`, `Row`, `TableHeader` and `TableBody` yield: the node, whose built form comes back (columns register themselves with it). */
export type TableNodes = Generator<PartialNode, void, readonly Node<unknown>[]>;

/**
 * Makes `component` an element of a `Table`: `nodes` is a generator over the builder's table
 * context, so a table element used outside a `Table` is an actionable error.
 */
export function defineTableItem<Component extends object, Props extends object>(
  component: Component,
  nodes: (props: Props, context: TableBuildContext) => TableNodes,
): Component & CollectionNodeStatic<Props> {
  const label = "name" in component && typeof component.name === "string" ? component.name : "";
  return Object.assign(component, {
    getCollectionNode(props: Props, context?: CollectionContext): TableNodes {
      if (!isTableContext(context)) throw new Error(`<${label}> only works inside a <Table>.`);
      return nodes(props, context);
    },
  });
}

/** Whether the dependencies stamped on `props` changed: a node built under older ones is stale. */
export function isStale(props: object): boolean {
  const invalidation = invalidationOf(props);
  return invalidation !== undefined && invalidation.box.current !== invalidation.deps;
}

/**
 * The partial nodes of the static elements of `children` (wrappers expanded), or of `items` with
 * a render function `children`.
 */
export function* tablePartials(
  props: object,
  children: ReactNode | ((item: never) => ReactNode),
  items: Iterable<unknown> | undefined,
  type: string,
  itemsName: string,
): Generator<PartialNode> {
  if (typeof children === "function") {
    if (items === undefined) {
      throw new Error(`props.children was a function but props.${itemsName} is missing`);
    }
    const renderer = wrapRenderer(children, invalidationOf(props));
    for (const value of items) yield { type, value, renderer };
  } else {
    for (const element of flattenChildren(
      resolveCollectionChildren(children, invalidationOf(props)),
    )) {
      yield { type, element };
    }
  }
}
