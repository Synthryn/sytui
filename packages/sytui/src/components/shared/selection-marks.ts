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

/** Fill of an off box or disc and of an off track. */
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

const SHAPE = "flex shrink-0 w-[2ch] justify-center";

/** A rounded box: a check mark when on, a dash when mixed, blank when off. */
export function checkboxMark(state: MarkState, isIndeterminate: boolean): ReactElement {
  const mark = isIndeterminate ? "─" : state.isSelected ? "✓" : " ";
  const filled = { ...state, isSelected: state.isSelected || isIndeterminate };
  return createElement(
    "span",
    { key: "indicator", className: `${SHAPE} rounded-md ${surface(filled)}` },
    mark,
  );
}

/** A disc: a dot when selected, blank when not. */
export function radioMark(state: MarkState): ReactElement {
  return createElement(
    "span",
    { key: "indicator", className: `${SHAPE} rounded-full ${surface(state)}` },
    state.isSelected ? "●" : " ",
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
