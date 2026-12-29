import type { ReactElement, ReactNode } from "react";
import { defineTableItem, tablePartials, type TableNodes } from "./table-build.ts";

export interface TableHeaderProps<Column = object> {
  /** Utilities added to the header row. In a table that scrolls by its own classes, give it a background. */
  className?: string;
  /** The objects `children` renders as columns, when it is a function. */
  columns?: Iterable<Column>;
  /** The `Column`s, or a function of each of `columns`. */
  children?: ReactNode | ((column: Column) => ReactNode);
}

export const TABLE_HEADER_CLASS_NAME = "flex flex-row border-b border-border text-muted-foreground";

function* headerNodes(props: TableHeaderProps<never>, context: { columns: unknown[] }): TableNodes {
  // Rows read the leaf columns from the context while the builder visits them; a rebuild starts over.
  context.columns = [];
  yield* tablePartials(props, props.children, props.columns, "column", "columns");
}

/** Describes the columns for the `Table` to render; never mounted. */
export const TableHeader = defineTableItem(function TableHeader<Column = object>(
  _props: TableHeaderProps<Column>,
): ReactElement | null {
  return null;
}, headerNodes);
