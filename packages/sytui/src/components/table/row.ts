import type { ReactElement, ReactNode } from "react";
import type { Key } from "react-stately";
import {
  flattenChildren,
  resolveCollectionChildren,
  type PartialNode,
} from "../shared/collections/index.ts";
import { invalidationOf } from "../shared/collections/invalidation.ts";
import { wrapRenderer } from "../shared/collections/resolve-children.ts";
import type { ListItemProps, ListItemRenderValues } from "../shared/list-collection.ts";
import {
  defineTableItem,
  isStale,
  isTableContext,
  type TableBuildContext,
  type TableNodes,
} from "./table-build.ts";
import { Cell } from "./cell.ts";

export type RowRenderProps = ListItemRenderValues;

export interface RowProps<Column = object> extends Omit<ListItemProps, "children"> {
  /** The columns `children` renders cells for, when it is a function. */
  columns?: Iterable<Column>;
  /** One `Cell` per column, or a function of each of `columns`. */
  children?: ReactNode | ((column: Column) => ReactNode);
}

/** Default utilities of a row (theme tokens only; hover, focus and selection shades come from `data-*`). */
export const ROW_CLASS_NAME =
  "flex flex-row min-h-[48px] border-b border-border last:border-transparent text-foreground data-[hovered]:bg-muted data-[focus-visible]:underline data-[selected]:bg-accent data-[selected]:text-accent-foreground data-[disabled]:text-muted-foreground data-[dragging]:text-muted-foreground data-[drop-target]:bg-muted data-[drop-target]:underline";

function keyOf(column: unknown): Key | undefined {
  if (typeof column !== "object" || column === null) return undefined;
  const key: unknown = "id" in column ? column.id : "key" in column ? column.key : undefined;
  return typeof key === "string" || typeof key === "number" ? key : undefined;
}

/** `colSpan` of a `Cell` element. */
function spanOf(element: ReactElement): number {
  const props: unknown = element.props;
  const span: unknown =
    typeof props === "object" && props !== null ? Reflect.get(props, "colSpan") : undefined;
  return typeof span === "number" ? span : 1;
}

/** The cells of a row: the selection cell, then one per column (a function of `columns`) or the static `Cell` elements. */
function* cellPartials(props: RowProps<never>, context: TableBuildContext): Generator<PartialNode> {
  if (context.showSelectionCheckboxes && context.selectionMode !== "none") {
    yield { type: "cell", key: "header", props: { isSelectionCell: true } };
  }
  const { children, columns } = props;
  if (typeof children === "function") {
    if (columns === undefined) {
      throw new Error("props.children was a function but props.columns is missing");
    }
    const render = wrapRenderer(children, invalidationOf(props));
    for (const column of columns) {
      const element = render(column);
      if (element === null) {
        throw new Error("A <Row> children function must return a <Cell> for each column.");
      }
      yield { type: "cell", element, key: keyOf(column) };
    }
    return;
  }
  const elements = flattenChildren(resolveCollectionChildren(children, invalidationOf(props)));
  let spanned = 0;
  for (const element of elements) {
    spanned += element.type === Cell ? spanOf(element) : 1;
    yield { type: "cell", element };
  }
  if (spanned !== context.columns.length) {
    throw new Error(
      `Cell count must match column count. Found ${String(spanned)} cells and ${String(context.columns.length)} columns.`,
    );
  }
}

function* rowNodes(props: RowProps<never>, context: TableBuildContext): TableNodes {
  yield {
    type: "item",
    key: props.id,
    props,
    textValue: props.textValue ?? "",
    "aria-label": props["aria-label"],
    hasChildNodes: true,
    childNodes: () => cellPartials(props, context),
    // A row is rebuilt when the columns, or what they are shown with, changed since it was built.
    shouldInvalidate: (next) =>
      isStale(props) ||
      !isTableContext(next) ||
      next.columns.length !== context.columns.length ||
      next.columns.some((column, index) => column.key !== context.columns[index]?.key) ||
      next.showSelectionCheckboxes !== context.showSelectionCheckboxes ||
      next.selectionMode !== context.selectionMode,
  };
}

/**
 * A row of a `Table`: one `Cell` per column, or a function of `columns`. The `Table` renders it,
 * so this element only describes the row (its `id` is the key) and is never mounted.
 */
export const Row = defineTableItem(function Row<Column = object>(
  _props: RowProps<Column>,
): ReactElement | null {
  return null;
}, rowNodes);
