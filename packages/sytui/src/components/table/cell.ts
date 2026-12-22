import type { ReactElement } from "react";
import type { Key } from "react-stately";
import { defineCollectionItem } from "../shared/collections/index.ts";
import type { RenderProps, RenderValues } from "../shared/props-render.ts";

export interface CellRenderProps extends RenderValues {
  isPressed: boolean;
  isFocused: boolean;
  isFocusVisible: boolean;
  /** The cell's row is selected. */
  isSelected: boolean;
  /** The cell's row is disabled. */
  isDisabled: boolean;
}

export interface CellProps extends RenderProps<CellRenderProps> {
  id?: Key;
  /** Columns the cell spans. Default 1. */
  colSpan?: number;
  /** The text typeahead matches when this is a row header cell; default string or number children. */
  textValue?: string;
  "aria-label"?: string;
}

export const CELL_CLASS_NAME =
  "flex flex-row items-center px-2 overflow-hidden data-[focus-visible]:underline";

export const SELECTION_CELL_CLASS_NAME = "flex flex-row items-center pl-2 pr-1";

function textOf(props: CellProps): string {
  if (props.textValue !== undefined && props.textValue !== "") return props.textValue;
  const { children } = props;
  if (typeof children === "string" && children !== "") return children;
  if (typeof children === "number") return String(children);
  return props["aria-label"] ?? "";
}

/** Describes a cell for the `Table` to render; never mounted itself. */
export const Cell = defineCollectionItem(
  function Cell(_props: CellProps): ReactElement | null {
    return null;
  },
  (props: CellProps) => ({
    type: "cell",
    props,
    rendered: props.children,
    textValue: textOf(props),
    "aria-label": props["aria-label"],
    hasChildNodes: false,
  }),
);
