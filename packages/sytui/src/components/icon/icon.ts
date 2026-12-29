import { createElement, type ReactElement, type Ref } from "react";
import type { DirectHandle } from "../../react/index.ts";
import { boundedCells, columnsWide, rowsHigh } from "../shared/cell-fallback.ts";
import {
  toIntrinsicProps,
  useRenderProps,
  type RenderProps,
  type RenderValues,
} from "../shared/props-render.ts";

/** The bundled icons. */
export const ICON_NAMES = Object.freeze([
  "check",
  "close",
  "plus",
  "minus",
  "chevron-up",
  "chevron-down",
  "chevron-left",
  "chevron-right",
  "arrow-up",
  "arrow-down",
  "arrow-left",
  "arrow-right",
  "search",
  "menu",
  "info",
  "warning",
  "error",
  "star",
  "heart",
  "folder",
  "file",
  "copy",
  "trash",
  "settings",
  "play",
  "pause",
  "user",
] as const);

export type IconName = (typeof ICON_NAMES)[number];

export interface IconProps extends Omit<RenderProps<RenderValues>, "children"> {
  id?: string;
  name: IconName;
  /** Accessible name. Without one the icon is decoration and hidden from assistive technology. */
  label?: string;
  /**
   * The application's own character for the cell route, one grapheme of one or two cells, in place
   * of the bundled one. Use it only when the terminal's font is known to have it.
   */
  glyph?: string;
  /** Rows the icon takes, 1 to 64; it is twice as many cells wide. Default: 1. */
  size?: number;
  ref?: Ref<DirectHandle>;
}

const RAW_PROPS = ["icon.name", "icon.label", "icon.glyph"] as const;

/**
 * A bundled icon in the color of the surrounding text: vector artwork on a graphics terminal, one
 * plain character on cells.
 */
export function Icon(props: IconProps): ReactElement {
  if (!ICON_NAMES.includes(props.name)) {
    throw new TypeError(`Icon name ${JSON.stringify(props.name)} is not a bundled icon`);
  }
  const rows = boundedCells(props.size ?? 1, "Icon size", 64);
  const resolved = useRenderProps({
    ...props,
    children: undefined,
    values: {},
    defaultClassName: "inline-block shrink-0",
  });
  return createElement("div", {
    ...toIntrinsicProps(
      {
        ...props,
        ...resolved,
        role: props.label === undefined ? undefined : "img",
        "aria-label": props.label,
        "aria-hidden": props.label === undefined ? true : undefined,
        children: undefined,
        style: { ...resolved.style, width: columnsWide(rows * 2), height: rowsHigh(rows) },
      },
      RAW_PROPS,
    ),
    "icon.name": props.name,
    "icon.label": props.label,
    "icon.glyph": props.glyph,
  });
}
