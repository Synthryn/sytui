import { createElement } from "react";
import type { ComponentDoc } from "../shared/doc.ts";
import { Label } from "../label/label.ts";
import { Radio } from "./radio.ts";
import { RadioGroup } from "./radio-group.ts";

// #region demo
const Demo = () =>
  createElement(
    RadioGroup,
    { defaultValue: "dark" },
    createElement(Label, null, "Theme"),
    createElement(Radio, { value: "light" }, "Light"),
    createElement(Radio, { value: "dark" }, "Dark"),
    createElement(Radio, { value: "system" }, "System"),
  );
// #endregion

export default {
  name: "RadioGroup",
  slug: "radio-group",
  group: "Selection",
  description:
    "Owns which of its radios is selected and is one Tab stop. The arrow keys move focus and selection between the radios and wrap.",
  Demo,
  variants: [
    {
      title: "Horizontal",
      Demo: () =>
        createElement(
          RadioGroup,
          { "aria-label": "Size", orientation: "horizontal", defaultValue: "m" },
          createElement(Radio, { value: "s" }, "S"),
          createElement(Radio, { value: "m" }, "M"),
          createElement(Radio, { value: "l" }, "L"),
        ),
    },
    {
      title: "Disabled and invalid",
      Demo: () =>
        createElement(
          RadioGroup,
          { "aria-label": "Plan", isDisabled: true, isInvalid: true },
          createElement(Radio, { value: "free" }, "Free"),
          createElement(Radio, { value: "pro" }, "Pro"),
        ),
    },
    {
      title: "Read only and required",
      Demo: () =>
        createElement(
          RadioGroup,
          { "aria-label": "Tier", isReadOnly: true, isRequired: true, defaultValue: "a" },
          createElement(Radio, { value: "a" }, "Alpha"),
          createElement(Radio, { value: "b" }, "Beta"),
        ),
    },
  ],
  props: [
    { name: "id", type: "string", description: "Element id." },
    {
      name: "value",
      type: "string | null",
      description: "The controlled selected value; pair it with onChange.",
    },
    {
      name: "defaultValue",
      type: "string | null",
      default: "null",
      description: "The initially selected value of an uncontrolled group.",
    },
    {
      name: "onChange",
      type: "(value: string) => void",
      description: "Called with the value of the radio that became selected.",
    },
    {
      name: "orientation",
      type: '"horizontal" | "vertical"',
      default: '"vertical"',
      description: "Lays the radios out in a row or a column; every arrow key moves either way.",
    },
    {
      name: "isDisabled",
      type: "boolean",
      default: "false",
      description: "Disables every radio inside.",
    },
    {
      name: "isReadOnly",
      type: "boolean",
      default: "false",
      description: "Keeps the radios focusable but unchangeable.",
    },
    {
      name: "isRequired",
      type: "boolean",
      default: "false",
      description: "Marks the group required for styling.",
    },
    {
      name: "isInvalid",
      type: "boolean",
      default: "false",
      description: "Marks the group invalid; a FieldError inside renders.",
    },
    { name: "aria-label", type: "string", description: "Names the group without a Label." },
    { name: "aria-labelledby", type: "string", description: "Id of the element naming the group." },
    {
      name: "aria-describedby",
      type: "string",
      description: "Id of the element describing the group.",
    },
    {
      name: "slot",
      type: "string | null",
      description: "Names the slot of RadioGroupContext to read.",
    },
    {
      name: "className",
      type: "string | (values) => string",
      default: '"flex flex-col w-fit"',
      description: "Replaces the default utilities.",
    },
    {
      name: "style",
      type: "CSSProperties | (values) => CSSProperties",
      description: "Inline declarations.",
    },
    {
      name: "children",
      type: "ReactNode | (values) => ReactNode",
      description: "The Label, the Radios, a description and a FieldError.",
    },
    { name: "ref", type: "Ref<DirectHandle>", description: "The group's host element." },
  ],
  renderProps: [
    { name: "orientation", type: '"horizontal" | "vertical"', description: "The layout." },
    { name: "isDisabled", type: "boolean", description: "The group is disabled." },
    { name: "isReadOnly", type: "boolean", description: "The group is read only." },
    { name: "isRequired", type: "boolean", description: "The group is required." },
    { name: "isInvalid", type: "boolean", description: "The group is invalid." },
    { name: "isFocusWithin", type: "boolean", description: "A radio inside holds focus." },
  ],
  dataAttributes: [
    { name: "data-orientation", description: "horizontal or vertical." },
    { name: "data-disabled", description: "Present while disabled." },
    { name: "data-readonly", description: "Present while read only." },
    { name: "data-required", description: "Present while required." },
    { name: "data-invalid", description: "Present while invalid." },
    { name: "data-focus-within", description: "Present while a radio inside holds focus." },
  ],
  keys: [
    {
      key: "Tab",
      action: "Enters the group at the selected radio, or the first when none is selected.",
    },
    { key: "ArrowDown / ArrowRight", action: "Selects the next radio, wrapping." },
    { key: "ArrowUp / ArrowLeft", action: "Selects the previous radio, wrapping." },
    { key: "Space", action: "Selects the focused radio." },
  ],
  a11y: {
    role: "radiogroup",
    name: "its Label, else aria-label",
    states: ["disabled", "orientation"],
    notes: [
      "A group with neither a Label nor aria-label is not published.",
      "The group publishes its `orientation` (vertical by default).",
      "Disabled radios are skipped by Tab and the arrow keys.",
    ],
  },
  source: `const Demo = () =>
  createElement(
    RadioGroup,
    { defaultValue: "dark" },
    createElement(Label, null, "Theme"),
    createElement(Radio, { value: "light" }, "Light"),
    createElement(Radio, { value: "dark" }, "Dark"),
    createElement(Radio, { value: "system" }, "System"),
  );`,
} satisfies ComponentDoc;
