import type { ReactElement, ReactNode } from "react";
import type { Key, Node, SortDirection } from "react-stately";
import { flattenChildren, resolveCollectionChildren } from "../shared/collections/index.ts";
import { invalidationOf } from "../shared/collections/invalidation.ts";
import type { RenderProps, RenderValues } from "../shared/props-render.ts";
import { defineTableItem, isStale, isTableContext, type TableNodes } from "./table-build.ts";

/** A width in terminal cells (a number, or its text), a percentage of the table (`"25%"`), or a share of the free space (`"2fr"`). */
export type ColumnSize = number | `${number}` | `${number}%` | `${number}fr`;
export type ColumnStaticSize = number | `${number}` | `${number}%`;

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
  /** The column stays at this width. */
  width?: ColumnSize;
  /** The width until the user resizes the column. Default `"1fr"`. */
  defaultWidth?: ColumnSize;
  /** Cells the column is never narrower than. */
  minWidth?: ColumnStaticSize;
  /** Cells a fixed-width column is never wider than. */
  maxWidth?: ColumnStaticSize;
}

export const COLUMN_CLASS_NAME =
  "flex flex-row items-center px-2 overflow-hidden text-muted-foreground data-[hovered]:bg-hover data-[hovered]:text-foreground data-[pressed]:bg-secondary data-[pressed]:text-secondary-foreground data-[focus-visible]:bg-focus data-[focus-visible]:text-focus-foreground";

/** The text of a header, also one that has a resizer beside it. */
function textOf(rendered: unknown): string | undefined {
  const parts = Array.isArray(rendered) ? rendered : [rendered];
  const text = parts
    .filter((part) => typeof part === "string" || typeof part === "number")
    .join("");
  return text === "" ? undefined : text;
}

function* columnNodes(props: ColumnProps, context: object): TableNodes {
  const nested =
    props.title === undefined || typeof props.children === "function"
      ? []
      : flattenChildren(resolveCollectionChildren(props.children, invalidationOf(props))).filter(
          (element) => element.type === Column,
        );
  const rendered = props.title ?? props.children;
  const text = props.textValue ?? textOf(rendered);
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

/** Describes a column (with `title`, a group of columns) for the `Table` to render; never mounted. */
export const Column = defineTableItem(function Column(_props: ColumnProps): ReactElement | null {
  return null;
}, columnNodes);
