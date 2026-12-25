import { createContext, createElement, useContext, type ReactNode } from "react";
import { useDrawing, type Drawing } from "../../react/root-context.ts";

/**
 * The size of a control, by name. Every control takes the same names and gives them the same
 * height, so a button, a field, a select and a tab of one size always line up.
 */
export type ControlSize = "small" | "default" | "large" | "icon";

/** The names used before; they keep working. */
export type LegacyControlSize = "sm" | "md" | "lg";
export type ControlSizeProp = ControlSize | LegacyControlSize;

const RENAMED: Readonly<Record<LegacyControlSize, ControlSize>> = {
  sm: "small",
  md: "default",
  lg: "large",
};

export const sizeName = (size: ControlSizeProp): ControlSize =>
  size === "sm" || size === "md" || size === "lg" ? RENAMED[size] : size;

/**
 * The one table of heights. Nothing else in the library names a row.
 * - `pixels`: text and surfaces are pixels. Two rows, like the web's 32 px; the engine puts the label in the middle.
 * - `mixed`: pixel surfaces around the terminal's own text, which can only stand on a row. The box is
 *   two rows drawn around the label's row; the margin is the row its upper half needs.
 * - `cells`: characters only. Three rows, the least that has a middle row.
 */
const BOX: Readonly<Record<Drawing, Readonly<Record<ControlSize, string>>>> = {
  pixels: {
    small: "h-4 rounded",
    default: "h-8 rounded-md",
    large: "h-12 rounded-md",
    icon: "h-8 w-[4ch] rounded-md",
  },
  mixed: {
    small: "h-4 rounded",
    default: "mt-4 h-8 rounded-md",
    large: "h-12 rounded-md",
    icon: "mt-4 h-8 w-[4ch] rounded-md",
  },
  cells: {
    small: "h-4 rounded",
    default: "h-12 rounded-md",
    large: "h-12 rounded-md",
    icon: "h-12 w-[7ch] rounded-md",
  },
};

const PADDING: Readonly<Record<ControlSize, string>> = {
  small: "px-2",
  default: "px-4",
  large: "px-6",
  icon: "px-0",
};

/**
 * Keyboard focus of a box-shaped control: a ring around it. One row of cells has no room for a ring, so it fills.
 * The `selected` pair keeps a selected control's focus from being painted over by its own fill.
 */
export const focusRing = ({ drawing, size }: Control): string =>
  drawing === "cells" && size === "small"
    ? "data-[focus-visible]:bg-ring data-[focus-visible]:text-ring-foreground data-[selected]:data-[focus-visible]:bg-ring data-[selected]:data-[focus-visible]:text-ring-foreground data-[focus-visible]:underline"
    : "data-[focus-visible]:ring-2 data-[focus-visible]:ring-ring";

/** A control whose label stands in the middle, whatever height or width the author gives it. */
export const CENTRED = "flex shrink-0 flex-row items-center justify-center text-center";
/**
 * Drawn as pixels, a label of plain words fills its control, so that `text-center` places it to the pixel: shrink-wrapped
 * it is a box of whole columns, half a column off the middle whenever the free columns are odd. On cells there is
 * nothing finer than a column, and the box is centred as it is.
 */
export const fillLabel = (children: ReactNode, drawing: Drawing): ReactNode =>
  drawing === "pixels" && (typeof children === "string" || typeof children === "number")
    ? createElement("span", { className: "grow" }, children)
    : children;
/** A control whose content starts at the left and stands in the middle from top to bottom. */
export const LEADING = "flex flex-row items-center justify-start text-start";

/** The size a parent gives the controls in it (`Toolbar`, `Group`); a control's own `size` wins. */
export const ControlSizeContext = createContext<ControlSizeProp | null>(null);

export interface Control {
  readonly size: ControlSize;
  readonly drawing: Drawing;
  /** Height and corners of the box. */
  readonly box: string;
  /** The corner class inside `box`, for a surface drawn within the control. */
  readonly radius: string;
  /** Space beside the content. */
  readonly padding: string;
}

export function useControl(own: ControlSizeProp | undefined): Control {
  const inherited = useContext(ControlSizeContext);
  const drawing = useDrawing();
  const size = sizeName(own ?? inherited ?? "default");
  const box = BOX[drawing][size];
  const radius = size === "small" ? "rounded" : "rounded-md";
  return { size, drawing, box, radius, padding: PADDING[size] };
}

/**
 * How a field shows its edge, always inside its box, so that a field is painted exactly as tall as a button.
 * With pixels the edge is an inner ring. On cells an outline runs through the middle of the outer cells and
 * would look smaller than a filled button, so there a field is a fill, and only the focused one shows its border.
 */
export function fieldOutline(
  { drawing, size }: Control,
  focus: "focus" | "focus-within" | "data-[focus-visible]",
): string {
  const states = "data-[disabled]:text-muted-foreground";
  if (drawing !== "cells") {
    return `inset-ring-1 inset-ring-border data-[hovered]:bg-hover data-[pressed]:bg-accent data-[readonly]:bg-muted data-[readonly]:inset-ring-border/50 ${focus}:inset-ring-2 ${focus}:inset-ring-ring data-[disabled]:inset-ring-border/50 data-[invalid]:inset-ring-destructive ${states}`;
  }
  if (size === "small")
    return `bg-secondary text-secondary-foreground forced-colors:border-x forced-colors:border-border data-[hovered]:bg-hover data-[hovered]:text-foreground data-[pressed]:bg-accent data-[pressed]:text-accent-foreground data-[readonly]:bg-muted data-[readonly]:text-foreground ${focus}:bg-ring ${focus}:text-ring-foreground ${focus}:underline data-[invalid]:bg-destructive data-[invalid]:text-destructive-foreground ${states}`;
  return `bg-secondary text-secondary-foreground border border-secondary data-[hovered]:bg-hover data-[hovered]:text-foreground data-[hovered]:border-hover data-[pressed]:bg-accent data-[pressed]:text-accent-foreground data-[pressed]:border-accent data-[readonly]:bg-transparent ${focus}:border-ring data-[invalid]:border-destructive ${states}`;
}

/** Padding of a field: on cells the border already takes a column on each side. */
export const fieldPadding = ({ drawing, size, padding }: Control): string =>
  drawing === "cells" && size !== "small" ? "px-2" : padding;
