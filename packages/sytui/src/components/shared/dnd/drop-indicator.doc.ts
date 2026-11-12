import { createElement } from "react";
import type { ComponentDoc } from "../doc.ts";
import { DropIndicator } from "./drop-indicator.ts";

// #region demo
const Demo = () =>
  createElement(
    "view",
    { className: "flex flex-col" },
    createElement("text", null, "Apple"),
    createElement(DropIndicator, {
      target: { type: "item", key: "banana", dropPosition: "before" },
    }),
    createElement("text", null, "Banana"),
  );
// #endregion

export default {
  name: "DropIndicator",
  slug: "drop-indicator",
  group: "Selection",
  description:
    "The mark of a drop position between two items, rendered by a collection that takes drops. Use it from `renderDropIndicator` to restyle the default.",
  Demo,
  variants: [
    {
      title: "Custom content",
      Demo: () =>
        createElement(
          DropIndicator,
          {
            target: { type: "item", key: "banana", dropPosition: "after" },
            className: "text-primary",
          },
          createElement("text", null, "──── drop here ────"),
        ),
    },
  ],
  props: [
    {
      name: "target",
      type: "DropTarget",
      description:
        "The position it stands for. Inside a collection it shows only while the drag would drop there; outside one it always shows.",
    },
    {
      name: "className",
      type: "string | (values) => string",
      default: '"h-[16px] bg-primary" | "w-[8px] h-full bg-primary"',
      description: "Replaces the default utilities (a row between rows, a column between columns).",
    },
    {
      name: "style",
      type: "CSSProperties | (values) => CSSProperties",
      description: "Inline declarations.",
    },
    {
      name: "children",
      type: "ReactNode | (values) => ReactNode",
      description: "Content of the indicator.",
    },
  ],
  renderProps: [
    { name: "isDropTarget", type: "boolean", description: "The drag would drop here." },
  ],
  dataAttributes: [{ name: "data-drop-target", description: "The drag would drop here." }],
  keys: [],
  a11y: {
    role: "group",
    name: "Insert before/after <item>, from the collection",
    states: [],
    notes: [
      "A collection announces each keyboard drop target through its live status as the arrow keys move between them.",
    ],
  },
  source: `const Demo = () =>
  createElement(
    "view",
    { className: "flex flex-col" },
    createElement("text", null, "Apple"),
    createElement(DropIndicator, {
      target: { type: "item", key: "banana", dropPosition: "before" },
    }),
    createElement("text", null, "Banana"),
  );`,
} satisfies ComponentDoc;
