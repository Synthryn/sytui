import { createElement, Fragment, type ReactNode } from "react";
import { useNoColor } from "../../react/root-context.ts";

/**
 * Brackets round a button's label, where nothing else shows it: without colour the fill that gives a
 * button its shape is gone. `marked` asks for them with colour too: a filled control one row tall
 * keeps its fill under keyboard focus, so that a destructive button still looks like one, and a quiet
 * fill is lost in 16 colours (see `useLostFills`). They are decoration, so they stay out
 * of the accessible name. `inPadding`: the button has its default box, which is positioned, and the
 * brackets stand in its side padding, so that its width does not change. In a box of an author's own
 * they stand beside the label.
 */
export function useBrackets(children: ReactNode, inPadding: boolean, marked: boolean): ReactNode {
  const noColor = useNoColor();
  return noColor || marked ? bracketed(children, inPadding) : children;
}

export function bracketed(children: ReactNode, inPadding: boolean): ReactNode {
  const bracket = (glyph: "[" | "]", edge: "start-0" | "end-0"): ReactNode =>
    createElement(
      inPadding ? "div" : "span",
      {
        "aria-hidden": true,
        ...(inPadding
          ? { className: `absolute top-0 bottom-0 flex flex-col justify-center ${edge}` }
          : {}),
      },
      glyph,
    );
  return createElement(Fragment, null, bracket("[", "start-0"), children, bracket("]", "end-0"));
}
