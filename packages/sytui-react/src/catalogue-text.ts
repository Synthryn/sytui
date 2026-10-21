import type { UIChild, UIElement } from "@sytui/jsx";
import { Text, type TextProps } from "@sytui/ui";

/** Reconciled React text nodes carry content in semantic text props. */
export function catalogueText({ children, ...props }: TextProps): UIElement {
  return Text({ ...props, ...(children === undefined ? {} : { children: textContent(children) }) });
}

function textContent(child: UIChild): string {
  if (child === null || child === undefined || typeof child === "boolean") return "";
  if (typeof child === "string" || typeof child === "number" || typeof child === "bigint") {
    return String(child);
  }
  if ("kind" in child) {
    if (child.kind !== "text" || typeof child.props.text !== "string") {
      throw new TypeError("React catalogue Text cannot contain non-text elements");
    }
    return child.props.text;
  }
  return child.map(textContent).join("");
}
