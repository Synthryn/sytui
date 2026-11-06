import type { UIChild, UIStyle } from "@sytui/jsx";
import { applyPartStyle } from "./component-utils.ts";

/** A button's text label is not a target of its own: a click on it resolves to the button. Shortcut: only direct Text children, not text nested in a wrapper. */
const LABEL_HIT_THROUGH: UIStyle = { interaction: { pointerEvents: "none" } };

export function labelsHitThrough(child: UIChild | undefined): UIChild | undefined {
  if (Array.isArray(child))
    return Object.freeze(child.map((item: UIChild) => labelsHitThrough(item) ?? item));
  if (typeof child !== "object" || child === null || !("kind" in child) || child.kind !== "text") {
    return child;
  }
  return applyPartStyle(child, { style: LABEL_HIT_THROUGH });
}

/** shadcn buttons pad the label horizontally; a caller's own padding utility replaces the default. */
export function buttonDefaultPadding(callerClassName: string | undefined): string | undefined {
  return callerClassName !== undefined && /(?:^|\s)(?:[\w-]+:)*-?p[xylrse]?-/u.test(callerClassName)
    ? undefined
    : "px-2";
}
