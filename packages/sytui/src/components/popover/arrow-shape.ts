/** The arrow of a popover or tooltip where a cell is pixels: a triangle that stands on the box. */
import { createElement, type ReactElement } from "react";
import { colorForContrast } from "../../core/style-contrast.ts";
import type { PlacementSide } from "../../overlay-placement.ts";
import { useThemeValues } from "../../theme-provider/theme-colors.ts";
import { Canvas } from "../canvas/canvas.ts";
import type { CanvasColorObject } from "../shared/canvas-codec.ts";

/** The theme tokens of the box an arrow belongs to: its fill, and its border if it has one. */
export type ArrowSurface = readonly [fill: string, border?: string];

/**
 * The two slanted sides from one end of the base to the other, in the 8 by 16 grid of one cell.
 * The base lies on the cell's edge towards the box.
 */
const SIDES: Readonly<Record<PlacementSide, string>> = {
  bottom: "M 0 16 L 4 8 L 8 16",
  top: "M 0 0 L 4 8 L 8 0",
  right: "M 8 3 L 2 8 L 8 13",
  left: "M 0 3 L 6 8 L 0 13",
};

function colorOf(value: string | undefined): CanvasColorObject | undefined {
  const color = value === undefined || value === "" ? null : colorForContrast(value);
  if (color === null) return undefined;
  const { red, green, blue, alpha } = color;
  return { red, green, blue, alpha: Math.round(alpha * 255) };
}

/**
 * The triangle in the box's own colours, or `glyph` where the theme names no colour that a canvas
 * can draw.
 */
export function ArrowShape(props: {
  placement: PlacementSide;
  surface: ArrowSurface;
  glyph: ReactElement;
}): ReactElement {
  const [fillValue, borderValue] = useThemeValues(
    props.surface.filter((name) => name !== undefined),
  ).split("\n");
  const fill = colorOf(fillValue);
  if (fill === undefined) return props.glyph;
  const stroke = colorOf(borderValue);
  const sides = SIDES[props.placement];
  return createElement(Canvas, {
    alt: "arrow",
    width: 1,
    height: 1,
    shapes: [
      { path: `${sides} Z`, fill },
      ...(stroke === undefined ? [] : [{ path: sides, stroke, strokeWidth: 1 }]),
    ],
  });
}
