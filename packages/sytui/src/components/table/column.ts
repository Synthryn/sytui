import type { ReactElement, ReactNode } from "react";
import type { Key, Node, SortDirection } from "react-stately";
import { flattenChildren, resolveCollectionChildren } from "../shared/collections/index.ts";
import { invalidationOf } from "../shared/collections/invalidation.ts";
import type { RenderProps, RenderValues } from "../shared/props-render.ts";
import { defineTableItem, isStale, isTableContext, type TableNodes } from "./table-build.ts";

/** A width in terminal cells (a number, or its text), a percentage of the table (`"25%"`), or a share of the free space (`"2fr"`). */
export type ColumnSize = number | `${number}` | `${number}%` | `${number}fr`;
/** A bound in terminal cells or a percentage of the table. */
export type ColumnStaticSize = number | `${number}` | `${number}%`;

/** What a column's `className`, `style` and `children` function receive. */
export interface ColumnRenderProps extends RenderValues {
  isHovered: boolean;
  isPressed: boolean;
  isFocused: boolean;
  isFocusVisible: boolean;
  /** A press (or Enter, Space) on the header sorts by this column. */
  allowsSorting: boolean;
  /** The direction the table is sorted by this column, if it is. */
  sortDirection: SortDirection | undefined;
}

export interface ColumnProps extends RenderProps<ColumnRenderProps> {
  /** The column's key: the `column` of `sortDescriptor`, and the key of the cell it heads. */
  id?: Key;
  /** Makes this a group header named `title`; `children` are then the columns below it. */
  title?: ReactNode;
  /** The text of the header for assistive technology, when `children` is not text. */
  textValue?: string;
  "aria-label"?: string;
  /** The cells of this column name their row (typeahead matches them, and a selection checkbox is labelled with them). Default: the first column. */
  isRowHeader?: boolean;
  allowsSorting?: boolean;
  /** Default `"1fr"`. */
  width?: ColumnSize;
  /** Cells the column is never narrower than. */
  minWidth?: ColumnStaticSize;
  /** Cells a fixed-width column is never wider than. */
  maxWidth?: ColumnStaticSize;
}

/** Default utilities of a header cell (theme tokens only; hover and focus shades come from `data-*`). */
export const COLUMN_CLASS_NAME =
  "px-1 overflow-hidden text-foreground data-[hovered]:bg-primary data-[hovered]:text-primary-foreground data-[focus-visible]:underline";

function* columnNodes(props: ColumnProps, context: object): TableNodes {
  const nested =
    props.title === undefined || typeof props.children === "function"
      ? []
      : flattenChildren(resolveCollectionChildren(props.children, invalidationOf(props))).filter(
          (element) => element.type === Column,
        );
  const rendered = props.title ?? props.children;
  const text =
    props.textValue ?? (typeof rendered === "string" && rendered !== "" ? rendered : undefined);
  let built: readonly Node<unknown>[] = [];
  // A leaf column registers its node so rows know which cells to expect, also when it is reused from the cache.
  const register = (target: unknown): void => {
    if (!isTableContext(target)) return;
    for (const node of built) if (!node.hasChildNodes) target.columns.push(node);
  };
  built = yield {
    type: "column",
    key: props.id,
    props,
    rendered,
    textValue: text ?? props["aria-label"] ?? "",
    "aria-label": props["aria-label"],
    hasChildNodes: nested.length > 0,
    childNodes:
      nested.length === 0
        ? undefined
        : function* () {
            for (const element of nested) yield { type: "column", element };
          },
    shouldInvalidate: (next) => {
      if (isStale(props)) return true;
      register(next);
      return false;
    },
  };
  register(context);
}

/**
 * A column of a `Table`: its `children` are the header's content (text, or a function of the
 * column's state), the cells below it share its width. With `title`, a group of columns.
 * The `Table` renders it, so this element only describes the column and is never mounted.
 */
export const Column = defineTableItem(function Column(_props: ColumnProps): ReactElement | null {
  return null;
}, columnNodes);
