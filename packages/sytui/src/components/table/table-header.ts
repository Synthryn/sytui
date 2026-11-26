import type { ReactElement, ReactNode } from "react";
import { defineTableItem, tablePartials, type TableNodes } from "./table-build.ts";

export interface TableHeaderProps<Column = object> {
  /** The objects `children` renders as columns, when it is a function. */
  columns?: Iterable<Column>;
  /** The `Column`s, or a function of each of `columns`. */
  children?: ReactNode | ((column: Column) => ReactNode);
}

/** Default utilities of a header row. */
export const TABLE_HEADER_CLASS_NAME =
  "flex flex-row min-h-[48px] border-b border-border bg-background text-muted-foreground";

function* headerNodes(props: TableHeaderProps<never>, context: { columns: unknown[] }): TableNodes {
  // Rows read the leaf columns from the context while the builder visits them; a rebuild starts over.
  context.columns = [];
  yield* tablePartials(props, props.children, props.columns, "column", "columns");
}

/**
 * The header of a `Table`: its `Column`s. The `Table` renders the header rows, so this element only
 * describes them and is never mounted.
 */
export const TableHeader = defineTableItem(function TableHeader<Column = object>(
  _props: TableHeaderProps<Column>,
): ReactElement | null {
  return null;
}, headerNodes);
