import { createElement, useState, type ReactElement } from "react";
import { Button } from "../button/button.ts";
import type { ComponentDoc } from "../shared/doc.ts";
import { SharedElement } from "./shared-element.ts";
import { SharedElementTransition } from "./shared-element-transition.ts";

// #region demo
function Mover(): ReactElement {
  const [right, setRight] = useState(false);
  const box = createElement(SharedElement, {
    name: "box",
    className: "w-[16px] h-[16px] bg-primary",
  });
  return createElement(
    SharedElementTransition,
    null,
    createElement(
      "view",
      { className: "flex flex-col gap-1" },
      createElement(Button, { onPress: () => setRight(!right) }, "Move"),
      createElement(
        "view",
        { className: "flex flex-row" },
        createElement("view", { className: "w-[160px]" }, right ? null : box),
        createElement("view", { className: "w-[160px]" }, right ? box : null),
      ),
    ),
  );
}
const Demo = () => createElement(Mover);
// #endregion

export default {
  name: "SharedElement",
  slug: "shared-element",
  group: "Layout",
  description:
    "An element that glides from where a same-named one just was, when that one leaves and this one arrives in the same commit. On terminals that draw graphics it moves and scales; on the others it appears in place.",
  Demo,
  variants: [],
  props: [
    {
      name: "name",
      type: "string",
      description:
        "Elements with the same name in one SharedElementTransition are one element that moves.",
    },
    {
      name: "duration",
      type: "number",
      default: "200",
      description: "How long the move takes, in milliseconds.",
    },
    { name: "id", type: "string", description: "The element id." },
    {
      name: "className",
      type: "string | (values) => string",
      description: "Utilities of the element.",
    },
    {
      name: "style",
      type: "CSSProperties | (values) => CSSProperties",
      description: "Inline declarations; the function's defaultStyle carries the move's own.",
    },
    {
      name: "children",
      type: "ReactNode | (values) => ReactNode",
      description: "Content of the element.",
    },
  ],
  renderProps: [
    {
      name: "isEntering",
      type: "boolean",
      description: "The element arrived from another one and has not settled yet.",
    },
  ],
  dataAttributes: [],
  keys: [],
  a11y: {
    role: "none",
    name: "None",
    states: [],
    notes: [
      "The element is hidden from assistive technology and ignores the pointer.",
      "It is committed hidden, then shown at the old place, then released over duration, so it needs a host that reports layout; outside a SharedElementTransition it never moves.",
      "Under reduced motion it is in place at once.",
    ],
  },
  source: `function Mover(): ReactElement {
  const [right, setRight] = useState(false);
  const box = createElement(SharedElement, {
    name: "box",
    className: "w-[16px] h-[16px] bg-primary",
  });
  return createElement(
    SharedElementTransition,
    null,
    createElement(
      "view",
      { className: "flex flex-col gap-1" },
      createElement(Button, { onPress: () => setRight(!right) }, "Move"),
      createElement(
        "view",
        { className: "flex flex-row" },
        createElement("view", { className: "w-[160px]" }, right ? null : box),
        createElement("view", { className: "w-[160px]" }, right ? box : null),
      ),
    ),
  );
}
const Demo = () => createElement(Mover);`,
} satisfies ComponentDoc;
