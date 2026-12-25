import { createElement, type ReactElement } from "react";
import type { Drawing } from "../../react/root-context.ts";

export interface MarkState {
  isSelected: boolean;
  isDisabled: boolean;
  isInvalid: boolean;
}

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

/**
 * A mark holds one character. Two columns are square, and pixels can move the character half a column to
 * their middle; text that stands on cells has a middle column only in three.
 */
const shape = (drawing: Drawing): string =>
  `flex shrink-0 flex-row ${drawing === "pixels" ? "w-[2ch] justify-start" : "w-[3ch] justify-center"}`;

const glyph = (mark: string, drawing: Drawing): ReactElement =>
  createElement("span", { className: drawing === "pixels" ? "translate-x-[0.5ch]" : "" }, mark);

export function checkboxMark(
  state: MarkState,
  isIndeterminate: boolean,
  drawing: Drawing,
): ReactElement {
  const mark = isIndeterminate ? "─" : state.isSelected ? "✓" : " ";
  const filled = { ...state, isSelected: state.isSelected || isIndeterminate };
  return createElement(
    "div",
    { key: "indicator", className: `${shape(drawing)} rounded-md ${boxSurface(filled)}` },
    glyph(mark, drawing),
  );
}

export function radioMark(state: MarkState, drawing: Drawing): ReactElement {
  return createElement(
    "div",
    { key: "indicator", className: `${shape(drawing)} rounded-full ${boxSurface(state)}` },
    glyph(state.isSelected ? "●" : " ", drawing),
  );
}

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
