import { createElement, type ReactElement } from "react";

/**
 * The drawn indicators of Checkbox, Radio and Switch (`glyphs="unicode"`, the default). Each is a
 * filled shape the layout sizes, so the pixel route rounds it (a rounded box, a disc, a pill with
 * a round thumb) and the cell route paints whole cells of the same colours: a box of two cells
 * with a check mark in it, a two-cell disc with a dot, a four-cell track with a two-cell thumb.
 */

export interface MarkState {
  isSelected: boolean;
  isDisabled: boolean;
  isInvalid: boolean;
}

/** Fill of an off track: a ring outlines it. */
function surface({ isSelected, isDisabled, isInvalid }: MarkState): string {
  if (isDisabled) return "bg-muted text-muted-foreground ring-1 ring-border";
  if (isInvalid) {
    return isSelected
      ? "bg-destructive text-destructive-foreground"
      : "bg-destructive/30 text-destructive ring-1 ring-destructive";
  }
  return isSelected
    ? "bg-primary text-primary-foreground"
    : "bg-muted text-foreground ring-1 ring-border";
}

/** Fill of a box or disc: one row tall, so an off one is a plain fill, never a ring (it would draw as two bars on the cell route). */
function boxSurface(state: MarkState): string {
  if (state.isDisabled) return "bg-muted text-muted-foreground";
  if (state.isSelected) return surface(state);
  // The border token: unlike muted it reads on both bg-card and bg-background in every built-in theme, light and dark.
  return state.isInvalid ? "bg-destructive/30 text-destructive" : "bg-border text-foreground";
}

const SHAPE = "flex flex-col items-stretch shrink-0 w-[2ch]";

/** A mark's glyph centred in its shape to the pixel: a glyph is narrower than the cells it spans. */
const glyph = (mark: string): ReactElement =>
  createElement("span", { className: "text-center" }, mark);

/** A rounded box: a check mark when on, a dash when mixed, blank when off. */
export function checkboxMark(state: MarkState, isIndeterminate: boolean): ReactElement {
  const mark = isIndeterminate ? "─" : state.isSelected ? "✓" : " ";
  const filled = { ...state, isSelected: state.isSelected || isIndeterminate };
  return createElement(
    "div",
    { key: "indicator", className: `${SHAPE} rounded-md ${boxSurface(filled)}` },
    glyph(mark),
  );
}

/** A disc: a dot when selected, blank when not. */
export function radioMark(state: MarkState): ReactElement {
  return createElement(
    "div",
    { key: "indicator", className: `${SHAPE} rounded-full ${boxSurface(state)}` },
    glyph(state.isSelected ? "●" : " "),
  );
}

/** A pill track with a round thumb at the on (end) or off (start) side. */
export function switchMark(state: MarkState): ReactElement {
  const thumb = state.isDisabled
    ? "bg-border"
    : state.isSelected
      ? "bg-primary-foreground"
      : "bg-muted-foreground";
  return createElement(
    "div",
    {
      key: "indicator",
      className: `flex shrink-0 w-[4ch] rounded-full ${state.isSelected ? "justify-end" : "justify-start"} ${surface(state)}`,
    },
    createElement("div", { className: `w-[2ch] rounded-full ${thumb}` }, " "),
  );
}
