import type { ReactElement, ReactNode } from "react";
import { defineTableItem, tablePartials, type TableNodes } from "./table-build.ts";
import type { TableRenderProps } from "./table.ts";

export interface TableBodyProps<Item = object> {
  /** The objects `children` renders as rows, when it is a function. */
  items?: Iterable<Item>;
  /** The `Row`s, or a function of each of `items`. */
  children?: ReactNode | ((item: Item) => ReactNode);
  /** What to show while there are no rows. */
  renderEmptyState?: (values: TableRenderProps) => ReactNode;
}

function* bodyNodes(props: TableBodyProps<never>): TableNodes {
  yield {
    type: "body",
    hasChildNodes: true,
    props,
    childNodes: () => tablePartials(props, props.children, props.items, "item", "items"),
  };
}

/**
 * The rows of a `Table`: `Row`s, or a function of each of `items`. The `Table` renders them, so
 * this element only describes the body and is never mounted.
 */
export const TableBody = defineTableItem(function TableBody<Item = object>(
  _props: TableBodyProps<Item>,
): ReactElement | null {
  return null;
}, bodyNodes);
