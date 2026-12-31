import { useLook } from "../../chrome.tsx";
import type { StateProps } from "./axes.ts";

/**
 * Holding hover, press and focus still. Most parts of the library style the `data-*` marks they
 * set, so a page sets the same mark. Two kinds do not: a field takes its focus edge from the real
 * focus, and a check, radio or switch mark is drawn from the component's own state. For those this
 * repeats the classes the library uses, until the library offers a way to hold a state.
 */

/** A field: the box of `Input`, `TextArea`, `Group` or `DateInput`. `tall` is false for a small one. */
export function useFieldHeld(tall: boolean, props: StateProps): string {
  const { pixels } = useLook();
  if (props["data-hovered"] === "true")
    return pixels ? "bg-hover" : `bg-hover text-foreground ${tall ? "border-hover" : ""}`;
  if (props["data-pressed"] === "true")
    return pixels
      ? "bg-accent"
      : `bg-primary/30 text-foreground ${tall ? "border-primary/30" : ""}`;
  if (props["data-focus-visible"] !== "true") return "";
  if (pixels) return "outline-2 -outline-offset-2 outline-ring";
  return tall ? "border-ring" : "bg-focus text-focus-foreground underline";
}

/** The mark of a `Checkbox`, `Radio` or `Switch`: the first thing inside the control. */
export function useMarkHeld(selected: boolean, props: StateProps): string {
  const { pixels } = useLook();
  if (props["data-hovered"] === "true")
    return selected ? "*:first:bg-primary/85!" : "*:first:bg-hover!";
  if (props["data-pressed"] === "true")
    return selected ? "*:first:bg-primary/60!" : "*:first:bg-primary/40!";
  if (props["data-focus-visible"] !== "true") return "";
  return pixels
    ? "*:first:ring-2 *:first:ring-ring *:first:inset-ring-2 *:first:inset-ring-ring"
    : "*:first:bg-focus! *:first:text-focus-foreground!";
}

/**
 * A colour thumb and a resize handle draw hover and focus from their own state too: the thumb's
 * focus is bold and ringed, the handle lights its line and grip.
 */
export function useThumbHeld(props: StateProps): string {
  const { pixels } = useLook();
  if (props["data-focus-visible"] !== "true") return "";
  return pixels ? "font-bold ring-4 ring-ring" : "font-bold text-ring";
}

export const handleHeld = (props: StateProps): string =>
  props["data-hovered"] === "true" ? "**:border-ring! **:text-ring!" : "";
