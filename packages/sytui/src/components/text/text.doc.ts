import { createElement } from "react";
import type { ComponentDoc } from "../shared/doc.ts";
import { Text } from "./text.ts";

// #region demo
const Demo = () => createElement(Text, null, "Plain themed text");
// #endregion

export default {
  name: "Text",
  slug: "text",
  group: "Typography",
  description:
    'Themed text. In a field, slot="description" describes the control through aria-describedby.',
  Demo,
  variants: [
    {
      title: "Description slot",
      Demo: () =>
        createElement(Text, { slot: "description" }, "Shown muted when a field provides the slot"),
    },
  ],
  props: [
    { name: "id", type: "string", description: "Element id." },
    {
      name: "slot",
      type: "string | null",
      description: '"description" and "errorMessage" are filled by the enclosing field.',
    },
    {
      name: "className",
      type: "string | (values) => string",
      default: '"text-foreground"',
      description: "Replaces the default utilities.",
    },
    {
      name: "style",
      type: "CSSProperties | (values) => CSSProperties",
      description: "Inline declarations.",
    },
    { name: "children", type: "ReactNode | (values) => ReactNode", description: "The text." },
    { name: "ref", type: "Ref<DirectHandle>", description: "The text's host element." },
  ],
  renderProps: [],
  dataAttributes: [],
  keys: [],
  a11y: {
    role: "none (text)",
    name: "n/a",
    states: [],
    notes: [
      "A description slot is exposed as the control's accessible description, not as a node of its own.",
    ],
  },
  source: `const Demo = () => createElement(Text, null, "Plain themed text");`,
} satisfies ComponentDoc;
