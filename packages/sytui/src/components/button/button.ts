import { cn } from "../../jsx/class-names.ts";
import { FieldGroupContext } from "../shared/field-surface.ts";
import {
  Children,
  createElement,
  useContext,
  type ReactElement,
  type ReactNode,
  type Ref,
} from "react";
import { SpinnerGlyph } from "../spinner/spinner.ts";
import { usePixelLayout } from "../../react/root-context.ts";
import { useBrackets } from "../shared/brackets.ts";
import { LOST_HOVER, useLostFills } from "../shared/lost-fills.ts";
import type { DirectHandle } from "../../react/index.ts";
import type { KeyboardEvent, PressEvent, StateEvent } from "../shared/events.ts";
import { FormStateContext } from "../form/form-context.ts";
import { useFocusable } from "../shared/focus.ts";
import {
  CENTRED,
  FILLED_ROW_FOCUS,
  focusRing,
  isFilledRow,
  useControl,
  type Control,
  type ControlSize,
} from "../shared/control.ts";
import { knownName } from "../shared/known-name.ts";
import { HIT_SLOP } from "../shared/sizing.ts";
import { variants } from "../shared/variants.ts";
import { useHover } from "../shared/hover.ts";
import { usePress, type NoClickProps } from "../shared/press.ts";
import {
  useRenderProps,
  toIntrinsicProps,
  type RenderProps,
  type RenderValues,
} from "../shared/props-render.ts";
import { createSlotContext, useContextProps } from "../shared/slots.ts";

/**
 * `children` with neighbouring strings and numbers joined, so that the gap between icon and label
 * does not also split a label written as `Step {n}`, as a browser's anonymous flex item would not.
 * What React draws nothing for is left out first, so that it parts no text either.
 */
function joinedText(children: ReactNode): ReactNode {
  if (!Array.isArray(children)) return children;
  const out: ReactNode[] = [];
  for (const child of children as readonly ReactNode[]) {
    if (child === null || child === undefined || typeof child === "boolean") continue;
    const last = out.at(-1);
    const text = typeof child === "string" || typeof child === "number";
    if (text && (typeof last === "string" || typeof last === "number")) {
      out[out.length - 1] = `${String(last)}${String(child)}`;
    } else out.push(child);
  }
  return out;
}

/**
 * A pending button keeps its label and width: the spinner turns just before the label, in the padding.
 * A button of size `icon` has no padding: the spinner takes the icon's place.
 */
function pendingContent(label: ReactNode): ReactNode {
  return createElement(
    "div",
    { className: "relative flex flex-row items-center justify-center gap-2" },
    createElement(SpinnerGlyph, { className: "absolute end-full" }),
    label,
  );
}

export interface ButtonRenderProps extends RenderValues {
  isHovered: boolean;
  isPressed: boolean;
  isFocused: boolean;
  isFocusVisible: boolean;
  isDisabled: boolean;
  isPending: boolean;
}

type ButtonVariant = "primary" | "secondary" | "destructive" | "quiet";

/**
 * With pixels a ring in a colour near a filled button's would read as a larger button, so a gap
 * parts them. On cells the ring keeps its own colour: it stands on what is around the button.
 */
function filledRing({ drawing }: Control, variant: ButtonVariant): string {
  if (variant === "secondary" || variant === "quiet") return "";
  return drawing === "cells"
    ? ""
    : "data-[focus-visible]:ring-offset-2 data-[focus-visible]:ring-offset-background";
}

/** `small`, `default`, `large` or `icon`: the same heights as every other control. */
export type ButtonSize = ControlSize;

export interface ButtonProps extends RenderProps<ButtonRenderProps>, NoClickProps {
  id?: string;
  isDisabled?: boolean;
  /** A pending button keeps focus but ignores presses and reports `isPending`. */
  isPending?: boolean;
  autoFocus?: boolean;
  /** The emphasis of the default styling: a filled main action, a lower-emphasis fill, a destructive fill, or no fill until hovered. */
  variant?: ButtonVariant;
  /** The height and side padding of the default styling. */
  size?: ButtonSize;
  /** `"submit"` submits and `"reset"` resets the enclosing `Form` on a press; the default `"button"` does neither. */
  type?: "button" | "submit" | "reset";
  excludeFromTabOrder?: boolean;
  /** The name when the children carry no text. */
  "aria-label"?: string;
  "aria-labelledby"?: string;
  "aria-describedby"?: string;
  /** Set by a trigger (menu, select) while its popup is open. */
  "aria-expanded"?: boolean;
  "aria-controls"?: string;
  /** Set by a read-only select's trigger. */
  "aria-readonly"?: boolean;
  /** Set by a `Select` whose trigger is the button, which is then the field. */
  "aria-invalid"?: boolean;
  "aria-required"?: boolean;
  "aria-haspopup"?: "menu" | "listbox" | "dialog" | boolean;
  /** `"combobox"` for a select's trigger. */
  role?: "button" | "combobox";
  onPress?: (event: PressEvent) => void;
  onPressStart?: (event: PressEvent) => void;
  onPressEnd?: (event: PressEvent) => void;
  onPressChange?: (isPressed: boolean) => void;
  onHoverStart?: (event: StateEvent) => void;
  onHoverEnd?: (event: StateEvent) => void;
  onHoverChange?: (isHovering: boolean) => void;
  onFocus?: (event: StateEvent) => void;
  onBlur?: (event: StateEvent) => void;
  onFocusChange?: (isFocused: boolean) => void;
  onKeyDown?: (event: KeyboardEvent) => void;
  onKeyUp?: (event: KeyboardEvent) => void;
  slot?: string | null;
  /**
   * The classes a control built on `Button` (a select's trigger) starts from instead of `Button`'s
   * own; `className` adds to them. A function gets the box of the button's size.
   */
  look?: string | ((control: Control) => string);
  ref?: Ref<DirectHandle> | undefined;
}

/** Slot context of `Button`: a parent (a dialog, a field) provides props to the buttons below it. */
export const ButtonContext = createSlotContext<ButtonProps, DirectHandle>();

const STATES =
  "data-[disabled]:bg-muted data-[disabled]:text-muted-foreground data-[pending]:bg-muted data-[pending]:text-muted-foreground";

/** The look of a button by variant (theme tokens only); height and padding come from `useControl`. */
const LOOKS: Readonly<Record<ButtonVariant, string>> = {
  primary:
    "bg-primary text-primary-foreground data-[hovered]:bg-primary/80 data-[hovered]:text-primary-foreground data-[pressed]:bg-primary data-[pressed]:text-primary-foreground data-[pressed]:brightness-75",
  secondary:
    "bg-secondary text-secondary-foreground data-[hovered]:bg-hover data-[hovered]:text-foreground data-[pressed]:bg-secondary/60 data-[pressed]:text-secondary-foreground",
  destructive:
    "bg-destructive text-destructive-foreground forced-colors:underline data-[hovered]:bg-destructive/87 data-[hovered]:text-destructive-foreground data-[pressed]:bg-destructive data-[pressed]:text-destructive-foreground data-[pressed]:brightness-75",
  quiet:
    "text-foreground data-[pending]:bg-transparent data-[disabled]:bg-transparent data-[hovered]:bg-hover data-[pressed]:bg-secondary data-[pressed]:text-secondary-foreground",
};

const buttonVariants = variants({
  base: `${CENTRED} relative w-fit gap-2 ${STATES}`,
  variants: { variant: LOOKS },
  defaults: { variant: "primary" },
});

/**
 * What a button adds where 16 colours lose a quiet fill (see `useLostFills`): brackets for one that
 * is nothing but its fill (`bare`), and a line under the pointer where the hover fill is all of it.
 */
function lostFill(
  lost: boolean,
  variant: ButtonVariant,
  muted: boolean,
): { bare: boolean; classes: string } {
  const bare = lost && variant !== "quiet" && (variant === "secondary" || muted);
  const hover = lost && (variant === "secondary" || variant === "quiet") ? ` ${LOST_HOVER}` : "";
  return { bare, classes: bare ? `${hover} rounded-none` : hover };
}

/** Whether the last height in the author's string is `h-auto`: the box grows with what it holds. */
const lifted = (className: ButtonProps["className"]): boolean =>
  typeof className === "string" &&
  className.split(/\s+/u).findLast((name) => name.startsWith("h-")) === "h-auto";

/**
 * The box of a button that grows with its content: the height of its size is the least it has, so
 * one line looks as without the class. A further line adds its row, and the space above and below
 * stays even. A size of three rows has that space as whole rows. One of two rows drawn in pixels
 * has half a row on each side: there the box takes one row more than its content, and either the
 * content is drawn half a row down (`shifted`: its text must be in elements) or, around terminal
 * text, the surface half a row up. With `layout: "pixels"` half a row is padding.
 */
function grownBox(
  { box, padding, size, drawing }: Control,
  pixelLayout: boolean,
): { classes: string; shifted: boolean } {
  const least = box.replace(/(?<=^| )h-(?=\d)/u, "min-h-");
  if (size === "small") return { classes: `${least} ${padding}`, shifted: false };
  if (!box.split(" ").includes("h-8"))
    return { classes: `${least} ${padding} py-4`, shifted: false };
  if (pixelLayout) return { classes: `${least} ${padding} py-2`, shifted: false };
  // Terminal text stays on its rows: there the surface is drawn half a row up around it.
  if (drawing === "mixed")
    return { classes: `${least} ${padding} pb-4 -translate-y-[0.5lh]`, shifted: false };
  return { classes: `${least} ${padding} pb-4 *:translate-y-[0.5lh]`, shifted: true };
}

/** The box classes of the button: those of its size, grown where `className` lifts the height. */
function sizeBox(
  control: Control,
  className: ButtonProps["className"],
  pixelLayout: boolean,
): { classes: string; shifted: boolean } {
  return lifted(className)
    ? grownBox(control, pixelLayout)
    : { classes: `${control.box} ${control.padding}`, shifted: false };
}

/** `children` with each run of text in an element of its own, so that a class can move it. */
const asElements = (children: ReactNode): ReactNode =>
  Children.map(children, (child) =>
    typeof child === "string" || typeof child === "number"
      ? createElement("span", null, child)
      : child,
  );

/** A pressable control: Enter, Space and a mouse click press it. */
export function Button(props: ButtonProps): ReactElement {
  const [merged, ref] = useContextProps(props, ButtonContext);
  const { isDisabled = false, isPending = false, type = "button" } = merged;
  const form = useContext(FormStateContext);
  const { hoverProps, isHovered } = useHover({ ...merged, isDisabled });
  const { pressProps, isPressed } = usePress({
    ...merged,
    isDisabled: isDisabled || isPending,
    onPress: (event) => {
      merged.onPress?.(event);
      if (type === "submit") form?.submit();
      else if (type === "reset") form?.reset();
    },
  });
  const {
    focusableProps,
    ref: focusRef,
    isFocused,
    isFocusVisible,
  } = useFocusable({
    ...merged,
    isDisabled,
    ref,
  });
  const values: ButtonRenderProps = {
    isHovered,
    isPressed,
    isFocused,
    isFocusVisible,
    isDisabled,
    isPending,
  };
  // A button inside the box of a field fits between its borders.
  const inField = useContext(FieldGroupContext);
  const fieldSize = inField && merged.look === undefined ? "small" : undefined;
  const control = useControl(merged.size ?? fieldSize);
  // A small button on cells has one column of padding: a pending one gives it to the spinner, not the cap.
  const narrow = control.size === "small" && control.drawing === "cells";
  const pending = isPending ? ` relative${narrow ? " rounded-none" : ""}` : "";
  const variant = knownName("variant", merged.variant ?? "primary", LOOKS, "primary");
  const filled = isFilledRow(control, variant === "primary" || variant === "destructive");
  const lost = lostFill(useLostFills(), variant, isDisabled || isPending);
  const look = typeof merged.look === "function" ? merged.look(control) : merged.look;
  const pixelLayout = usePixelLayout();
  const sized = sizeBox(control, merged.className, pixelLayout);
  const resolved = useRenderProps({
    ...merged,
    values,
    defaultClassName:
      look ??
      cn(
        `${buttonVariants({ variant })} ${filled ? FILLED_ROW_FOCUS : focusRing(control)} ${sized.classes}${pending}${lost.classes}`,
        // Joined through `cn` so that it wins over the ring colour of `focusRing`.
        filledRing(control, variant),
      ),
  });
  const { children, ...rest } = resolved;
  const joined = joinedText(children);
  const label = sized.shifted && look === undefined ? asElements(joined) : joined;
  const spinner = control.size === "icon" && look === undefined;
  const busy = spinner
    ? createElement(SpinnerGlyph, { className: "flex flex-row" })
    : pendingContent(label);
  // Around the pending wrapper, which is positioned itself: the brackets stand at the button's edges.
  const labelled = useBrackets(
    isPending ? busy : label,
    merged.look === undefined && typeof merged.className !== "function",
    look === undefined && (lost.bare || (isFocusVisible && filled)),
  );
  return createElement(
    "div",
    toIntrinsicProps({
      id: merged.id,
      "aria-label": merged["aria-label"],
      "aria-labelledby": merged["aria-labelledby"],
      "aria-describedby": merged["aria-describedby"],
      "aria-expanded": merged["aria-expanded"],
      "aria-controls": merged["aria-controls"],
      "aria-readonly": merged["aria-readonly"],
      "aria-invalid": merged["aria-invalid"],
      "aria-required": merged["aria-required"],
      "aria-haspopup": merged["aria-haspopup"],
      hitSlop: HIT_SLOP,
      ...(isPending ? { "aria-disabled": "true", "aria-busy": "true" } : {}),
      ...rest,
      ...hoverProps,
      ...pressProps,
      ...focusableProps,
      role: merged.role ?? "button",
      ref: focusRef,
    }),
    labelled,
  );
}
