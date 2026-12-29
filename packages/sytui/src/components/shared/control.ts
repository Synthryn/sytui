import { createContext, useContext } from "react";
import { logEvent } from "../../core/logging.ts";
import { useDrawing, type Drawing } from "../../react/root-context.ts";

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
 * The `selected` pair keeps a selected control's focus from being painted over by its own fill, and
 * what is inside takes the fill's text colour: a colour of its own may not be readable on it.
 */
export const focusRing = ({ drawing, size }: Control): string =>
  drawing === "cells" && size === "small"
    ? "data-[focus-visible]:bg-ring data-[focus-visible]:text-ring-foreground data-[focus-visible]:**:text-ring-foreground data-[focus-visible]:**:data-[slot=keyboard]:bg-ring data-[hovered]:data-[focus-visible]:bg-ring data-[hovered]:data-[focus-visible]:text-ring-foreground data-[selected]:data-[focus-visible]:bg-ring data-[selected]:data-[focus-visible]:text-ring-foreground data-[focus-visible]:underline"
    : `data-[focus-visible]:ring-2 data-[focus-visible]:ring-ring${
        // On cells the ring is drawn on the control's own fill, so a filled one rings in its text colour.
        drawing === "cells" ? " data-[selected]:data-[focus-visible]:ring-primary-foreground" : ""
      }`;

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
  const size = knownSize(own ?? inherited ?? "default");
  const box = BOX[drawing][size];
  const radius = size === "small" ? "rounded" : "rounded-md";
  return { size, drawing, box, radius, padding: PADDING[size] };
}

/** The state of a field that shows its focus: its own, or that of the input inside its box. */
export type FieldFocus = "focus" | "focus-within" | "data-[focus-visible]";

/** The classes of a field's edge under focus, spelled whole so that a scan of the source finds them. */
const FIELD_FOCUS: Readonly<
  Record<FieldFocus, Readonly<Record<"pixels" | "oneRow" | "tall", string>>>
> = {
  focus: {
    pixels: "focus:inset-ring-2 focus:inset-ring-ring",
    oneRow:
      "focus:bg-ring focus:text-ring-foreground focus:underline data-[hovered]:focus:bg-ring data-[hovered]:focus:text-ring-foreground",
    tall: "focus:bg-clip-padding focus:border-ring data-[hovered]:focus:border-ring data-[invalid]:focus:border-ring data-[invalid]:focus:bg-destructive/25",
  },
  "focus-within": {
    pixels: "focus-within:inset-ring-2 focus-within:inset-ring-ring",
    oneRow:
      "focus-within:bg-ring focus-within:text-ring-foreground focus-within:underline data-[hovered]:focus-within:bg-ring data-[hovered]:focus-within:text-ring-foreground",
    tall: "focus-within:bg-clip-padding focus-within:border-ring data-[hovered]:focus-within:border-ring data-[invalid]:focus-within:border-ring data-[invalid]:focus-within:bg-destructive/25",
  },
  "data-[focus-visible]": {
    pixels: "data-[focus-visible]:inset-ring-2 data-[focus-visible]:inset-ring-ring",
    oneRow:
      "data-[focus-visible]:bg-ring data-[focus-visible]:text-ring-foreground data-[focus-visible]:underline data-[hovered]:data-[focus-visible]:bg-ring data-[hovered]:data-[focus-visible]:text-ring-foreground",
    tall: "data-[focus-visible]:bg-clip-padding data-[focus-visible]:border-ring data-[hovered]:data-[focus-visible]:border-ring data-[invalid]:data-[focus-visible]:border-ring data-[invalid]:data-[focus-visible]:bg-destructive/25",
  },
};

/**
 * How a field shows its edge, always inside its box, so that a field is painted exactly as tall as a button.
 * With pixels the edge is an inner ring. On cells an outline runs through the middle of the outer cells and
 * would look smaller than a filled button, so there a field is a fill with a border of the same colour. Only a
 * focused or invalid one shows its border line, and its fill then stops inside that line.
 * A pressed one takes a tint of the primary colour: in several themes the accent is the fill itself.
 * A disabled field there is an outline without a fill: a placeholder is already dim, so dim text alone would not show it.
 */
export function fieldOutline({ drawing, size }: Control, focus: FieldFocus): string {
  const focused = FIELD_FOCUS[focus];
  if (drawing !== "cells") {
    return `inset-ring-1 inset-ring-border data-[hovered]:bg-hover data-[pressed]:bg-accent data-[readonly]:bg-muted data-[readonly]:inset-ring-border/50 data-[disabled]:inset-ring-border/50 data-[invalid]:inset-ring-destructive data-[invalid]:data-[readonly]:inset-ring-destructive data-[disabled]:text-muted-foreground data-[invalid]:data-[disabled]:inset-ring-border/50 data-[invalid]:data-[disabled]:text-muted-foreground ${focused.pixels}`;
  }
  if (size === "small")
    return `bg-secondary text-secondary-foreground forced-colors:border-x forced-colors:border-border data-[hovered]:bg-hover data-[hovered]:text-foreground data-[pressed]:bg-primary/30 data-[pressed]:text-foreground data-[readonly]:bg-muted data-[readonly]:text-foreground data-[disabled]:bg-transparent data-[invalid]:bg-destructive data-[invalid]:text-destructive-foreground data-[invalid]:data-[readonly]:bg-destructive data-[invalid]:data-[readonly]:text-destructive-foreground data-[disabled]:text-muted-foreground data-[invalid]:data-[disabled]:bg-transparent data-[invalid]:data-[disabled]:text-muted-foreground ${focused.oneRow}`;
  // Focus owns the border; an invalid field that has it shows its error in the fill.
  return `bg-secondary text-secondary-foreground border border-secondary data-[hovered]:bg-hover data-[hovered]:text-foreground data-[hovered]:border-hover data-[pressed]:bg-primary/30 data-[pressed]:text-foreground data-[pressed]:border-primary/30 data-[readonly]:bg-muted data-[readonly]:text-foreground data-[readonly]:border-muted data-[disabled]:bg-transparent data-[disabled]:border-border data-[invalid]:bg-clip-padding data-[invalid]:border-destructive data-[invalid]:data-[readonly]:border-destructive data-[disabled]:text-muted-foreground data-[invalid]:data-[disabled]:border-border data-[invalid]:data-[disabled]:text-muted-foreground ${focused.tall}`;
}

/** Padding of a field: on cells the border already takes a column on each side. */
export const fieldPadding = ({ drawing, size, padding }: Control): string =>
  drawing === "cells" && size !== "small" ? "px-2" : padding;
