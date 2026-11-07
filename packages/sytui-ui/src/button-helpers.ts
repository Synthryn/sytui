import { createElement, type UIChild, type UIElement, type UIStyle } from "@sytui/jsx";
import { copyElementMetadata } from "@sytui/jsx/_internal/semantic-projection";
import { applyPartStyle } from "./component-utils.ts";

const LABEL_HIT_THROUGH: UIStyle = { interaction: { pointerEvents: "none" } };

/**
 * A button's label is not a target of its own: a click anywhere on it resolves to the button.
 * Every descendant passes the hit through except one that authored its own interaction
 * (an `interaction` style or action bindings), which keeps its whole subtree.
 */
export function labelsHitThrough(child: UIChild | undefined): UIChild | undefined {
  if (Array.isArray(child))
    return Object.freeze(child.map((item: UIChild) => labelsHitThrough(item) ?? item));
  if (typeof child === "string" || typeof child === "number" || typeof child === "bigint") {
    return passThrough(createElement("text", { text: String(child) }));
  }
  return typeof child === "object" && child !== null && "kind" in child ? hitThrough(child) : child;
}

function hitThrough(element: UIElement): UIElement {
  const style = element.props.style;
  const authored =
    element.props.bindings !== undefined ||
    (typeof style === "object" && style !== null && "interaction" in style);
  return authored ? element : passThrough(element);
}

function passThrough(element: UIElement): UIElement {
  const styled = applyPartStyle(element, { style: LABEL_HIT_THROUGH });
  if (element.children.length === 0) return styled;
  const next = createElement(
    styled.kind,
    styled.props,
    element.children.map(hitThrough),
    styled.key,
  );
  return copyElementMetadata(styled, next, passThrough);
}

/** shadcn buttons pad the label horizontally; a caller's own padding utility replaces the default. */
export function buttonDefaultPadding(callerClassName: string | undefined): string | undefined {
  return callerClassName !== undefined && /(?:^|\s)(?:[\w-]+:)*-?p[xylrse]?-/u.test(callerClassName)
    ? undefined
    : "px-2";
}
