import { createElement, Fragment, type ReactNode } from "react";
import { useNoColor } from "../../react/root-context.ts";

/** Without colour the fill that gives a button its shape is gone; brackets keep it visible. */
export function useNoColorBrackets(children: ReactNode): ReactNode {
  return useNoColor() ? createElement(Fragment, null, "[ ", children, " ]") : children;
}
