import { createElement } from "react";
import type { ComponentDoc } from "../shared/doc.ts";
import { Separator } from "./separator.ts";

// #region demo
const Demo = () =>
  createElement(
    "view",
    { className: "flex flex-col gap-1" },
    createElement("text", null, "Above"),
    createElement(Separator, { "aria-label": "Section break" }),
    createElement("text", null, "Below"),
  );
// #endregion

export default {
  name: "Separator",
  slug: "separator",
  group: "Layout",
  description: "A rule between groups of content, horizontal or vertical.",
  Demo,
  variants: [
    {
      title: "Vertical",
      Demo: () =>
        createElement(
          "view",
          { className: "flex-row gap-1 h-3" },
          createElement("text", null, "Left"),
          createElement(Separator, { orientation: "vertical" }),
          createElement("text", null, "Right"),
        ),
    },
  ],
  props: [
    { name: "id", type: "string", description: "Element id." },
    {
      name: "orientation",
      type: '"horizontal" | "vertical"',
      default: '"horizontal"',
      description: "Direction of the rule.",
    },
    {
      name: "aria-label",
      type: "string",
      description: "Gives the separator an accessible name; without it nothing is published.",
    },
    {
      name: "slot",
      type: "string | null",
      description: "Names the slot of SeparatorContext to read.",
    },
    {
      name: "className",
      type: "string | (values) => string",
      default: '"w-full border-t border-border" | "h-full border-l border-border"',
      description: "Replaces the default utilities.",
    },
    {
      name: "style",
      type: "CSSProperties | (values) => CSSProperties",
      description: "Inline declarations.",
    },
    { name: "ref", type: "Ref<DirectHandle>", description: "The separator's host element." },
  ],
  renderProps: [
    {
      name: "orientation",
      type: '"horizontal" | "vertical"',
      description: "The resolved orientation.",
    },
  ],
  dataAttributes: [{ name: "data-orientation", description: "horizontal or vertical." }],
  keys: [],
  a11y: {
    role: "separator",
    name: "aria-label (optional)",
    states: [],
    notes: ["An unnamed separator is decorative and publishes nothing to the accessibility tree."],
  },
  source: `const Demo = () =>
  createElement(
    "view",
    { className: "flex flex-col gap-1" },
    createElement("text", null, "Above"),
    createElement(Separator, { "aria-label": "Section break" }),
    createElement("text", null, "Below"),
  );`,
} satisfies ComponentDoc;
