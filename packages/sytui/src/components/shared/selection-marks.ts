import { createElement, type ReactElement, type ReactNode } from "react";
import type { Drawing } from "../../react/root-context.ts";
import { Icon } from "../icon/icon.ts";

export interface MarkState {
  isSelected: boolean;
  isDisabled: boolean;
  isInvalid: boolean;
  isReadOnly?: boolean;
  isHovered?: boolean;
  isPressed?: boolean;
  isFocusVisible?: boolean;
}

/**
 * Fill of a box, disc or track. No `ring-*` at rest: a mark is one row tall, and on the cell route a ring there
 * paints as two bars.
 */
function fill(state: MarkState, rest: string): string {
  if (state.isDisabled) return "bg-muted text-muted-foreground";
  if (state.isReadOnly === true) {
    return state.isSelected
      ? "bg-secondary text-secondary-foreground"
      : "bg-transparent text-muted-foreground";
  }
  const { isSelected, isInvalid, isHovered, isPressed } = state;
  if (isInvalid) {
    if (isSelected) {
      const shade = isPressed ? "/60" : isHovered ? "/85" : "";
      return `bg-destructive${shade} text-destructive-foreground`;
    }
    return `bg-destructive/${isPressed ? "60" : isHovered ? "45" : "30"} text-destructive`;
  }
  if (isSelected) {
    const shade = isPressed ? "/60" : isHovered ? "/85" : "";
    return `bg-primary${shade} text-primary-foreground`;
  }
  return `${isPressed ? "bg-primary/40" : isHovered ? "bg-hover" : rest} text-foreground`;
}

/** On cells focus recolours the mark itself; on pixels there is room for a ring around it. */
function surface(state: MarkState, drawing: Drawing, rest: string): string {
  if (state.isFocusVisible !== true) return fill(state, rest);
  return drawing === "cells"
    ? "bg-ring text-ring-foreground"
    : `${fill(state, rest)} ring-2 ring-ring`;
}

const box = (
  drawing: Drawing,
  radius: "rounded-md" | "rounded-full",
  state: MarkState,
  children: ReactNode,
): ReactElement => {
  // An empty box on pixels is an outline: the border token can equal the foreground (high contrast),
  // so no glyph may stand on a fill of it. On cells the brackets draw the box.
  const rest = drawing === "cells" ? "bg-secondary" : "inset-ring-1 inset-ring-border";
  return createElement(
    "div",
    {
      key: "indicator",
      "aria-hidden": true,
      className: `flex shrink-0 flex-row justify-center ${drawing === "pixels" ? "w-[2ch] items-center" : "w-[3ch]"} ${radius} ${surface(state, drawing, rest)}`,
    },
    children,
  );
};

export function checkboxMark(
  state: MarkState,
  isIndeterminate: boolean,
  drawing: Drawing,
): ReactElement {
  const filled = { ...state, isSelected: state.isSelected || isIndeterminate };
  if (drawing === "cells") {
    const mark = isIndeterminate ? "─" : state.isSelected ? "✓" : " ";
    return box(drawing, "rounded-md", filled, createElement("span", null, `[${mark}]`));
  }
  const icon = isIndeterminate ? "minus" : state.isSelected ? "check" : null;
  return box(
    drawing,
    "rounded-md",
    filled,
    icon === null ? null : createElement(Icon, { name: icon }),
  );
}

/** A Markdown task box: read-only, and two cells wide on both routes to fit the list marker column. */
export function taskMark(isSelected: boolean): ReactElement {
  return createElement(
    "div",
    {
      key: "indicator",
      "aria-hidden": true,
      className: `flex shrink-0 flex-row w-[2ch] justify-start rounded-md ${isSelected ? "bg-primary text-primary-foreground" : "bg-border text-foreground"}`,
    },
    createElement("span", { className: "translate-x-[0.5ch]" }, isSelected ? "✓" : " "),
  );
}

/** The colour of a radio's dot on pixels: the colour its glyph would have. */
function dot({ isDisabled, isReadOnly, isInvalid }: MarkState): string {
  if (isDisabled) return "bg-muted-foreground";
  if (isReadOnly === true) return "bg-secondary-foreground";
  return isInvalid ? "bg-destructive-foreground" : "bg-primary-foreground";
}

export function radioMark(state: MarkState, drawing: Drawing): ReactElement {
  if (drawing === "cells") {
    const mark = state.isSelected ? "●" : " ";
    return box(drawing, "rounded-full", state, createElement("span", null, `(${mark})`));
  }
  return box(
    drawing,
    "rounded-full",
    state,
    state.isSelected
      ? createElement("div", { className: `w-[6px] h-[6px] rounded-full ${dot(state)}` })
      : null,
  );
}

function thumbColor(state: MarkState, drawing: Drawing): string {
  if (state.isDisabled) return "bg-border";
  if (state.isFocusVisible === true && drawing === "cells") return "bg-ring-foreground";
  if (state.isReadOnly === true) return "bg-muted-foreground";
  return state.isSelected ? "bg-primary-foreground" : "bg-muted-foreground";
}

export function switchMark(state: MarkState, drawing: Drawing): ReactElement {
  return createElement(
    "div",
    {
      key: "indicator",
      "aria-hidden": true,
      className: `flex shrink-0 w-[4ch] rounded-full ${state.isSelected ? "justify-end" : "justify-start"} ${surface(state, drawing, "bg-border")}`,
    },
    createElement("div", { className: `w-[2ch] rounded-full ${thumbColor(state, drawing)}` }, " "),
  );
}
