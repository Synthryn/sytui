import { createElement } from "react";
import type { ComponentDoc } from "../shared/doc.ts";
import { Group } from "./group.ts";

// #region demo
const Demo = () =>
  createElement(
    Group,
    { "aria-label": "Toolbar", className: "flex gap-1 data-[focus-within]:bg-muted" },
    createElement("view", { focusable: true }, createElement("text", null, "Bold")),
    createElement("view", { focusable: true }, createElement("text", null, "Italic")),
  );
// #endregion

export default {
  name: "Group",
  slug: "group",
  group: "Layout",
  description:
    "Lays out related controls as one group and exposes hover and focus-within for styling.",
  Demo,
  variants: [
    {
      title: "Disabled and invalid",
      Demo: () =>
        createElement(
          Group,
          { "aria-label": "Address", isDisabled: true, isInvalid: true },
          createElement("text", null, "Street"),
        ),
    },
  ],
  props: [
    { name: "id", type: "string", description: "Element id." },
    {
      name: "isDisabled",
      type: "boolean",
      default: "false",
      description: "Disables hover tracking and publishes the disabled state.",
    },
    {
      name: "isInvalid",
      type: "boolean",
      default: "false",
      description: "Marks the group invalid for styling.",
    },
    {
      name: "size",
      type: '"sm" | "lg"',
      default: '"lg"',
      description:
        "Inside a field the group draws the field's box: large is three rows tall, small is one row. The input in the group takes the same size.",
    },
    {
      name: "aria-label",
      type: "string",
      description: "Names the group; without it the text of its content names it.",
    },
    { name: "aria-labelledby", type: "string", description: "Id of the element naming the group." },
    { name: "slot", type: "string | null", description: "Names the slot of GroupContext to read." },
    {
      name: "className",
      type: "string | (values) => string",
      default: '"flex"; inside a field, the field\'s rounded box',
      description: "Replaces the default utilities; the input inside then draws its own box.",
    },
    {
      name: "style",
      type: "CSSProperties | (values) => CSSProperties",
      description: "Inline declarations.",
    },
    {
      name: "children",
      type: "ReactNode | (values) => ReactNode",
      description: "The grouped controls.",
    },
    { name: "ref", type: "Ref<DirectHandle>", description: "The group's host element." },
  ],
  renderProps: [
    { name: "isHovered", type: "boolean", description: "The pointer is over the group." },
    { name: "isFocusWithin", type: "boolean", description: "A descendant holds focus." },
    { name: "isDisabled", type: "boolean", description: "The group is disabled." },
    { name: "isInvalid", type: "boolean", description: "The group is invalid." },
  ],
  dataAttributes: [
    { name: "data-hovered", description: "Present while the pointer is over the group." },
    { name: "data-focus-within", description: "Present while a descendant holds focus." },
    { name: "data-disabled", description: "Present while disabled." },
    { name: "data-invalid", description: "Present while invalid." },
  ],
  keys: [],
  a11y: {
    role: "group",
    name: "aria-label",
    states: ["disabled"],
    notes: ["Named by aria-label, else by its text; a group with neither is not published."],
  },
  source: `const Demo = () =>
  createElement(
    Group,
    { "aria-label": "Toolbar", className: "flex gap-1 data-[focus-within]:bg-muted" },
    createElement("view", { focusable: true }, createElement("text", null, "Bold")),
    createElement("view", { focusable: true }, createElement("text", null, "Italic")),
  );`,
} satisfies ComponentDoc;
