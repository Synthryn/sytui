import { createElement, Fragment, type ReactNode } from "react";
import { useNoColor } from "../../react/root-context.ts";

/**
 * Without colour the fill that gives a button its shape is gone; brackets keep it visible.
 * They are decoration, so they stay out of the accessible name.
 */
export function useNoColorBrackets(children: ReactNode, space = " "): ReactNode {
  return useNoColor()
    ? createElement(
        Fragment,
        null,
        createElement("span", { "aria-hidden": true }, `[${space}`),
        children,
        createElement("span", { "aria-hidden": true }, `${space}]`),
      )
    : children;
}
