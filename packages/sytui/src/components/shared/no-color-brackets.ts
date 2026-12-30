import { createElement, Fragment, type ReactNode } from "react";
import { useNoColor } from "../../react/root-context.ts";

/**
 * Without colour the fill that gives a button its shape is gone; brackets keep it visible.
 * They are decoration, so they stay out of the accessible name. `inPadding`: the button has its
 * default box, which is positioned, and the brackets stand in its side padding, so that its width
 * does not change. In a box of an author's own they stand beside the label.
 */
export function useNoColorBrackets(children: ReactNode, inPadding: boolean): ReactNode {
  if (!useNoColor()) return children;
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
