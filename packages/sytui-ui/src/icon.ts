import { View as NativeView, type UICommonProps, type UIElement } from "@sytui/jsx";
import { authoredFallbackChildren } from "./cell-fallback-children.ts";
import { cells, mergeLayout, withRole } from "./component-helpers.ts";
import { cleanProps } from "./component-utils.ts";
import type { CatalogueComponent } from "./component-types.ts";

export const MAX_ICON_NAME_LENGTH = 64;
export const MAX_ICON_LABEL_LENGTH = 32;
export const MAX_ICON_GLYPH_LENGTH = 16;
export const MAX_ICON_SIZE = 16;
/** Cells per row of icon height: icons are two cells wide per row so the box is roughly square. */
export const ICON_CELLS_PER_ROW = 2;

export interface IconProps extends UICommonProps {
  /** Bundled icon name such as `"check"` (the engine owns the set). Unknown names show the label. */
  readonly name: string;
  /** Height in rows (default 1); the width is two cells per row. */
  readonly size?: number;
  /** ASCII text for the cell route and the accessible name; default `[name]`. */
  readonly label?: string;
  /** Declare that `glyph` is a Nerd Font symbol the terminal can draw. */
  readonly nerdFont?: boolean;
  /** One Nerd Font symbol, drawn on the cell route only when `nerdFont` is true. */
  readonly glyph?: string;
  /** Author subtree shown on the cell route instead of the glyph or label. */
  readonly cellFallback?: UIElement | readonly UIElement[];
}

function asciiLabel(value: string): string {
  if (value.length > MAX_ICON_LABEL_LENGTH || !/^[\u0020-\u007e]+$/u.test(value)) {
    throw new TypeError(`Icon label must be 1-${MAX_ICON_LABEL_LENGTH} printable ASCII characters`);
  }
  return value;
}

/**
 * Vector icon painted with the node's `color`. Cell route precedence:
 * `cellFallback`, then the declared Nerd Font glyph, then the ASCII label.
 */
export const Icon: CatalogueComponent<IconProps> = (props: IconProps): UIElement => {
  const { name, size = 1, label, nerdFont = false, glyph, cellFallback, children, ...rest } = props;
  if (typeof name !== "string" || name.length === 0 || name.length > MAX_ICON_NAME_LENGTH) {
    throw new TypeError(`Icon name must be 1-${MAX_ICON_NAME_LENGTH} characters`);
  }
  if (!Number.isInteger(size) || size < 1 || size > MAX_ICON_SIZE) {
    throw new RangeError(`Icon size must be an integer from 1 to ${MAX_ICON_SIZE} rows`);
  }
  if (glyph !== undefined && (glyph.length === 0 || glyph.length > MAX_ICON_GLYPH_LENGTH)) {
    throw new TypeError(`Icon glyph must be 1-${MAX_ICON_GLYPH_LENGTH} characters`);
  }
  const cellLabel = label === undefined ? `[${name}]` : asciiLabel(label);
  return NativeView(
    cleanProps({
      ...rest,
      "icon.name": name,
      "icon.label": cellLabel,
      "icon.nerdFont": nerdFont,
      "icon.glyph": glyph,
      children: [
        ...authoredFallbackChildren(cellFallback, "Icon"),
        ...(children === undefined ? [] : [children]),
      ],
      style: mergeLayout(rest.style, {
        width: cells(size * ICON_CELLS_PER_ROW),
        height: cells(size),
        overflow: "clip",
      }),
      semantics: withRole(
        { ...rest.semantics, description: rest.semantics?.description ?? "icon" },
        "region",
        label ?? name,
      ),
    }),
  );
};
