import { createContext, useContext } from "react";
import { logEvent } from "../../core/logging.ts";
import { useDrawing, useFewColors, type Drawing } from "../../react/root-context.ts";

/**
 * The size of a control, by name. Every control takes the same names and gives them the same
 * height, so a button, a field, a select and a tab of one size always line up.
 */
export type ControlSize = "small" | "default" | "large" | "icon";

/** The sizes of a control that holds text of any length: `icon` is a square for one glyph. */
export type TextSize = Exclude<ControlSize, "icon">;

/**
 * The one table of heights. Nothing else in the library names a row.
 * - `pixels`: text and surfaces are pixels. Two rows, like the web's 32 px; the engine puts the label in the middle.
 * - `mixed`: pixel surfaces around the terminal's own text, which can only stand on a row. The box is
 *   two rows drawn around the label's row; the margin is the row its upper half needs.
 * - `cells`: characters only. Three rows, the least that has a middle row.
 * A small box is one row high: `rounded` is the theme's radius there and would make a pill of it.
 */
const BOX: Readonly<Record<Drawing, Readonly<Record<ControlSize, string>>>> = {
  pixels: {
    small: "h-4 rounded-sm",
    default: "h-8 rounded-md",
    large: "h-12 rounded-md",
    icon: "h-8 w-[4ch] rounded-md",
  },
  mixed: {
    small: "h-4 rounded-sm",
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
 * The `selected` pair keeps a selected control's focus from being painted over by its own fill, and
 * what is inside takes the fill's text colour: a colour of its own may not be readable on it.
 */
export const focusRing = ({ drawing, size }: Control): string =>
  drawing === "cells" && size === "small"
    ? "data-[focus-visible]:bg-focus data-[focus-visible]:text-focus-foreground data-[focus-visible]:**:text-focus-foreground data-[focus-visible]:**:data-[slot=keyboard]:bg-focus data-[hovered]:data-[focus-visible]:bg-focus data-[hovered]:data-[focus-visible]:text-focus-foreground data-[selected]:data-[focus-visible]:bg-focus data-[selected]:data-[focus-visible]:text-focus-foreground data-[focus-visible]:underline"
    : "data-[focus-visible]:ring-2 data-[focus-visible]:ring-ring";

/**
 * A filled control one row tall has no room for a ring, and the focus fill would make a destructive
 * button and a primary one alike: it keeps its fill and is marked by brackets, a line and weight.
 */
export const isFilledRow = ({ drawing, size }: Control, filled: boolean): boolean =>
  filled && drawing === "cells" && size === "small";

export const FILLED_ROW_FOCUS = "data-[focus-visible]:underline data-[focus-visible]:font-bold";

/** A control whose label stands in the middle, whatever height or width the author gives it. */
export const CENTRED = "inline-flex shrink-0 flex-row items-center justify-center text-center";
/** A control whose content starts at the left and stands in the middle from top to bottom. */
export const LEADING = "flex flex-row items-center justify-start text-start";

/** The size a parent gives the controls in it (`Toolbar`, `Group`); a control's own `size` wins. */
export const ControlSizeContext = createContext<ControlSize | null>(null);

export interface Control {
  readonly size: ControlSize;
  readonly drawing: Drawing;
  /** Height and corners of the box. */
  readonly box: string;
  /** The corner class inside `box`, for a surface drawn within the control. */
  readonly radius: string;
  /** Space beside the content. */
  readonly padding: string;
  /** The terminal has 16 colours or none; see `useFewColors`. */
  readonly fewColors: boolean;
}

const warned = new Set<string>();

/** `size`, or `default` for a name the library does not have, which only untyped code can pass. */
function knownSize(size: ControlSize): ControlSize {
  if (Object.hasOwn(PADDING, size)) return size;
  if (!warned.has(size)) {
    warned.add(size);
    logEvent("warn", "sytui.control.unknown-size", {
      size,
      expected: Object.keys(PADDING).join(", "),
    });
  }
  return "default";
}

export function useControl(own: ControlSize | undefined): Control {
  const inherited = useContext(ControlSizeContext);
  const drawing = useDrawing();
  const fewColors = useFewColors();
  const size = knownSize(own ?? inherited ?? "default");
  const box = BOX[drawing][size];
  const radius = size === "small" ? "rounded" : "rounded-md";
  return { size, drawing, box, radius, padding: PADDING[size], fewColors };
}

/** The state of a field that shows its focus: its own, or that of the input inside its box. */
export type FieldFocus = "focus" | "focus-within" | "data-[focus-visible]";

/** The classes of a field's edge under focus, spelled whole so that a scan of the source finds them. */
const FIELD_FOCUS: Readonly<
  Record<FieldFocus, Readonly<Record<"pixels" | "oneRow" | "tall", string>>>
> = {
  focus: {
    pixels:
      "focus:outline-2 focus:-outline-offset-2 focus:outline-ring data-[readonly]:focus:outline-ring data-[invalid]:focus:outline-ring data-[invalid]:focus:bg-destructive/25 data-[hovered]:data-[invalid]:focus:bg-destructive/25 data-[invalid]:data-[readonly]:focus:outline-ring",
    oneRow:
      "focus:bg-focus focus:text-focus-foreground focus:underline data-[hovered]:focus:bg-focus data-[hovered]:focus:text-focus-foreground data-[readonly]:focus:bg-focus data-[readonly]:focus:text-focus-foreground data-[invalid]:focus:bg-focus data-[invalid]:focus:text-focus-foreground data-[invalid]:focus:bg-clip-padding data-[invalid]:focus:border-x data-[invalid]:focus:border-destructive data-[invalid]:focus:px-0 data-[invalid]:data-[readonly]:focus:bg-focus data-[invalid]:data-[readonly]:focus:text-focus-foreground data-[hovered]:data-[invalid]:focus:bg-focus data-[hovered]:data-[invalid]:focus:text-focus-foreground",
    tall: "focus:border-ring data-[hovered]:focus:border-ring data-[hovered]:focus:bg-secondary data-[readonly]:focus:border-ring data-[invalid]:focus:border-ring data-[invalid]:focus:bg-[color-mix(in_oklab,var(--color-destructive)_25%,var(--color-secondary))] data-[hovered]:data-[invalid]:focus:bg-[color-mix(in_oklab,var(--color-destructive)_25%,var(--color-secondary))] data-[invalid]:data-[readonly]:focus:border-ring",
  },
  "focus-within": {
    pixels:
      "focus-within:outline-2 focus-within:-outline-offset-2 focus-within:outline-ring data-[readonly]:focus-within:outline-ring data-[invalid]:focus-within:outline-ring data-[invalid]:focus-within:bg-destructive/25 data-[hovered]:data-[invalid]:focus-within:bg-destructive/25 data-[invalid]:data-[readonly]:focus-within:outline-ring",
    oneRow:
      "focus-within:bg-focus focus-within:text-focus-foreground focus-within:underline data-[hovered]:focus-within:bg-focus data-[hovered]:focus-within:text-focus-foreground data-[readonly]:focus-within:bg-focus data-[readonly]:focus-within:text-focus-foreground data-[invalid]:focus-within:bg-focus data-[invalid]:focus-within:text-focus-foreground data-[invalid]:focus-within:bg-clip-padding data-[invalid]:focus-within:border-x data-[invalid]:focus-within:border-destructive data-[invalid]:focus-within:px-0 data-[invalid]:data-[readonly]:focus-within:bg-focus data-[invalid]:data-[readonly]:focus-within:text-focus-foreground data-[hovered]:data-[invalid]:focus-within:bg-focus data-[hovered]:data-[invalid]:focus-within:text-focus-foreground",
    tall: "focus-within:border-ring data-[hovered]:focus-within:border-ring data-[hovered]:focus-within:bg-secondary data-[readonly]:focus-within:border-ring data-[invalid]:focus-within:border-ring data-[invalid]:focus-within:bg-[color-mix(in_oklab,var(--color-destructive)_25%,var(--color-secondary))] data-[hovered]:data-[invalid]:focus-within:bg-[color-mix(in_oklab,var(--color-destructive)_25%,var(--color-secondary))] data-[invalid]:data-[readonly]:focus-within:border-ring",
  },
  "data-[focus-visible]": {
    pixels:
      "data-[focus-visible]:outline-2 data-[focus-visible]:-outline-offset-2 data-[focus-visible]:outline-ring data-[readonly]:data-[focus-visible]:outline-ring data-[invalid]:data-[focus-visible]:outline-ring data-[invalid]:data-[focus-visible]:bg-destructive/25 data-[hovered]:data-[invalid]:data-[focus-visible]:bg-destructive/25 data-[invalid]:data-[readonly]:data-[focus-visible]:outline-ring",
    oneRow:
      "data-[focus-visible]:bg-focus data-[focus-visible]:text-focus-foreground data-[focus-visible]:underline data-[hovered]:data-[focus-visible]:bg-focus data-[hovered]:data-[focus-visible]:text-focus-foreground data-[readonly]:data-[focus-visible]:bg-focus data-[readonly]:data-[focus-visible]:text-focus-foreground data-[invalid]:data-[focus-visible]:bg-focus data-[invalid]:data-[focus-visible]:text-focus-foreground data-[invalid]:data-[pressed]:data-[focus-visible]:bg-focus data-[invalid]:data-[pressed]:data-[focus-visible]:text-focus-foreground data-[invalid]:data-[focus-visible]:bg-clip-padding data-[invalid]:data-[focus-visible]:border-x data-[invalid]:data-[focus-visible]:border-destructive data-[invalid]:data-[focus-visible]:px-0 data-[invalid]:data-[readonly]:data-[focus-visible]:bg-focus data-[invalid]:data-[readonly]:data-[focus-visible]:text-focus-foreground data-[hovered]:data-[invalid]:data-[focus-visible]:bg-focus data-[hovered]:data-[invalid]:data-[focus-visible]:text-focus-foreground",
    tall: "data-[focus-visible]:border-ring data-[hovered]:data-[focus-visible]:border-ring data-[hovered]:data-[focus-visible]:bg-secondary data-[readonly]:data-[focus-visible]:border-ring data-[invalid]:data-[focus-visible]:border-ring data-[invalid]:data-[pressed]:data-[focus-visible]:border-ring data-[invalid]:data-[focus-visible]:bg-[color-mix(in_oklab,var(--color-destructive)_25%,var(--color-secondary))] data-[hovered]:data-[invalid]:data-[focus-visible]:bg-[color-mix(in_oklab,var(--color-destructive)_25%,var(--color-secondary))] data-[invalid]:data-[readonly]:data-[focus-visible]:border-ring",
  },
};

/** The edge of a tall cell field at rest: the fill's colour, or a colour of its own where the two would paint alike. */
const TALL_EDGE = {
  fill: "border-secondary data-[hovered]:border-hover data-[readonly]:border-muted data-[pressed]:border-transparent data-[invalid]:data-[pressed]:border-destructive data-[disabled]:border-transparent data-[invalid]:data-[disabled]:border-transparent",
  own: "border-border data-[hovered]:border-border data-[readonly]:border-border data-[pressed]:border-border data-[invalid]:data-[pressed]:border-destructive data-[disabled]:border-border data-[invalid]:data-[disabled]:border-border",
} as const;

/**
 * How a field shows its edge, always inside its box, so that a field is painted exactly as tall as a button.
 * With pixels the edge is an outline inside the box, which lies over what the field holds. On cells
 * an outline runs through the middle of the outer cells and
 * would look smaller than a filled button, so there a field is a fill in every state, with a border of the same
 * colour. A focused or invalid one shows its border line over that fill, and a disabled one takes the muted fill
 * of a disabled button. In 16 colours and without colour a
 * fill cannot be told from what is around it, so the edge keeps a colour of its own.
 * A pressed one takes a tint of the primary colour: in several themes the accent is the fill itself.
 */
export function fieldOutline({ drawing, size, fewColors }: Control, focus: FieldFocus): string {
  const focused = FIELD_FOCUS[focus];
  if (drawing !== "cells") {
    return `outline-1 -outline-offset-1 outline-border data-[hovered]:bg-hover data-[pressed]:bg-accent data-[readonly]:bg-muted data-[readonly]:outline-border/50 data-[disabled]:outline-border/50 data-[invalid]:outline-destructive data-[invalid]:data-[readonly]:outline-destructive data-[disabled]:text-muted-foreground data-[invalid]:data-[disabled]:outline-border/50 data-[invalid]:data-[disabled]:text-muted-foreground ${focused.pixels}`;
  }
  if (size === "small")
    return `bg-secondary text-secondary-foreground forced-colors:border-x forced-colors:border-border ${fewColors ? "border-x border-border px-0 " : ""}data-[hovered]:bg-hover data-[hovered]:text-foreground data-[pressed]:bg-primary/30 data-[pressed]:text-foreground data-[readonly]:bg-muted data-[readonly]:text-foreground data-[disabled]:bg-muted data-[invalid]:bg-destructive data-[invalid]:text-destructive-foreground data-[invalid]:data-[pressed]:bg-destructive data-[invalid]:data-[pressed]:text-destructive-foreground data-[invalid]:data-[readonly]:bg-destructive data-[invalid]:data-[readonly]:text-destructive-foreground data-[disabled]:text-muted-foreground data-[invalid]:data-[disabled]:bg-muted data-[invalid]:data-[disabled]:text-muted-foreground ${focused.oneRow}`;
  // Focus owns the border; an invalid field that has it shows its error in the fill.
  return `bg-secondary text-secondary-foreground border ${fewColors ? TALL_EDGE.own : TALL_EDGE.fill} data-[hovered]:bg-hover data-[hovered]:text-foreground data-[pressed]:bg-primary/30 data-[pressed]:text-foreground data-[readonly]:bg-muted data-[readonly]:text-foreground data-[disabled]:bg-muted data-[invalid]:border-destructive data-[invalid]:data-[hovered]:bg-[color-mix(in_oklab,var(--color-destructive)_15%,var(--color-secondary))] data-[invalid]:data-[readonly]:border-destructive data-[disabled]:text-muted-foreground data-[invalid]:data-[disabled]:text-muted-foreground ${focused.tall}`;
}

/** Padding of a field: on cells the border already takes a column on each side. */
export const fieldPadding = ({ drawing, size, padding }: Control): string => {
  if (drawing !== "cells" || size === "small") return padding;
  return size === "large" ? "px-4" : "px-2";
};
