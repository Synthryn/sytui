import { createElement, type ReactElement, type ReactNode } from "react";
import { useAscii, useDrawing, type Drawing } from "../../react/root-context.ts";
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
  // An empty mark keeps its outline in every state, or it does not look like an option at all.
  const outline = rest.startsWith("inset-ring") ? rest : "";
  if (state.isDisabled) {
    return !state.isSelected && outline !== ""
      ? `${outline} inset-ring-border/50 text-muted-foreground`
      : "bg-muted text-muted-foreground";
  }
  if (state.isReadOnly === true) {
    if (state.isSelected) return "bg-secondary text-secondary-foreground";
    // A switch keeps a faint track, or only its knob would be left.
    const empty = rest === "bg-border" ? "bg-border/50" : "bg-transparent";
    return `${outline === "" ? empty : `${outline} inset-ring-border/50`} text-muted-foreground`;
  }
  const { isSelected, isInvalid, isHovered, isPressed } = state;
  if (isInvalid) {
    if (isSelected) {
      const shade = isPressed ? "/60" : isHovered ? "/85" : "";
      return `bg-destructive${shade} text-destructive-foreground`;
    }
    if (outline !== "" && !isPressed && !isHovered) {
      return `${outline} inset-ring-destructive text-destructive`;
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
    ? "bg-focus text-focus-foreground"
    : // The inner half stays in sight where a neighbouring row paints over the outer one.
      `${fill(state, rest)} ring-2 ring-ring inset-ring-2 inset-ring-ring`;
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
    // A box without content is zero rows tall on pixels and paints nothing.
    children ?? createElement("span", null, " "),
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

/**
 * A Markdown task box, read-only: `[ ]` or a ticked one in cells, as `Checkbox` writes it, and a box
 * two cells wide where it is drawn. An open box has no fill, or boxes on neighbouring rows merge.
 */
export function TaskMark({ isSelected }: { readonly isSelected: boolean }): ReactElement {
  const drawing = useDrawing();
  const tick = useAscii() ? "x" : "✓";
  const cells = drawing === "cells";
  const paint = isSelected
    ? "bg-primary text-primary-foreground"
    : cells
      ? "text-foreground"
      : "inset-ring-1 inset-ring-border text-foreground";
  return createElement(
    "div",
    {
      key: "indicator",
      "aria-hidden": true,
      dir: "ltr",
      className: `flex shrink-0 flex-row justify-start ${cells ? "w-[3ch]" : "w-[2ch] rounded-md"} ${paint}`,
    },
    cells
      ? createElement("span", null, `[${isSelected ? tick : " "}]`)
      : // The tick moves half a cell from the left edge to the middle, in every language.
        createElement("span", { className: "translate-x-[0.5ch]" }, isSelected ? tick : " "),
  );
}

export function radioMark(state: MarkState, drawing: Drawing): ReactElement {
  if (drawing === "cells") {
    const mark = state.isSelected ? "●" : " ";
    return box(drawing, "rounded-full", state, createElement("span", null, `(${mark})`));
  }
  // A glyph, not a sized box: sizes snap to whole cells, so a box cannot sit between two of them.
  const dot = state.isSelected ? createElement("span", { className: "text-xs" }, "●") : null;
  return box(drawing, "rounded-full", state, dot);
}

function thumbColor(state: MarkState, drawing: Drawing): string {
  if (state.isDisabled) return "bg-border";
  if (state.isFocusVisible === true && drawing === "cells") return "bg-focus-foreground";
  if (state.isReadOnly === true) return "bg-muted-foreground";
  // With pixels the track shows all round the knob, so a white one stands out even on a white card.
  if (state.isSelected && drawing === "pixels") {
    return state.isInvalid ? "bg-destructive-foreground" : "bg-primary-foreground";
  }
  // Elsewhere the knob's end reaches past the track: the text colour is told from both the track and the card.
  return "bg-foreground";
}

export function switchMark(state: MarkState, drawing: Drawing): ReactElement {
  const inset = drawing === "pixels" ? " scale-75" : "";
  // Focused on cells, the track is the focus fill and the knob its text colour, which can be the
  // page's: a cell of track stands on both sides of it, or it would be a gap in the page.
  const enclosed = drawing === "cells" && state.isFocusVisible === true;
  const shape = enclosed ? "w-[1ch] mx-[1ch]" : `w-[2ch] rounded-full${inset}`;
  return createElement(
    "div",
    {
      key: "indicator",
      "aria-hidden": true,
      className: `flex shrink-0 w-[4ch] rounded-full ${state.isSelected ? "justify-end" : "justify-start"} ${surface(state, drawing, "bg-border")}`,
    },
    createElement("div", { className: `${shape} ${thumbColor(state, drawing)}` }, " "),
  );
}
