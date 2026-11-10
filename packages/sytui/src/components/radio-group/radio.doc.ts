import { createElement } from "react";
import type { ComponentDoc } from "../shared/doc.ts";
import { Radio } from "./radio.ts";
import { RadioGroup } from "./radio-group.ts";

// #region demo
const Demo = () =>
  createElement(
    RadioGroup,
    { "aria-label": "Plan", defaultValue: "pro" },
    createElement(Radio, { value: "free" }, "Free"),
    createElement(Radio, { value: "pro" }, "Pro"),
    createElement(Radio, { value: "team", isDisabled: true }, "Team"),
  );
// #endregion

export default {
  name: "Radio",
  slug: "radio",
  group: "Selection",
  description:
    "One choice of a RadioGroup, selected by Space or a click. It is a Tab stop only while selected, or while no radio is.",
  Demo,
  props: [
    { name: "id", type: "string", description: "Element id." },
    {
      name: "value",
      type: "string",
      description: "What the group's value becomes when this radio is selected.",
    },
    {
      name: "isDisabled",
      type: "boolean",
      default: "false",
      description: "Leaves the Tab order and the arrow-key walk, and ignores input.",
    },
    {
      name: "glyphs",
      type: '"unicode" | "ascii"',
      default: '"unicode"',
      description: "Which default glyphs draw the radio.",
    },
    { name: "autoFocus", type: "boolean", description: "Takes focus when it mounts." },
    {
      name: "excludeFromTabOrder",
      type: "boolean",
      description: "Keeps it focusable by ref but off the Tab walk.",
    },
    {
      name: "onPress",
      type: "(event: PressEvent) => void",
      description:
        "Also onPressStart, onPressEnd and onPressChange; onHoverStart, onHoverEnd, onHoverChange; onFocus, onBlur, onFocusChange; onKeyDown, onKeyUp.",
    },
    {
      name: "aria-label",
      type: "string",
      description: "Names the radio when its content is not plain text.",
    },
    { name: "aria-labelledby", type: "string", description: "Id of the element naming the radio." },
    {
      name: "aria-describedby",
      type: "string",
      description: "Id of the element describing the radio.",
    },
    { name: "slot", type: "string | null", description: "Names the slot of RadioContext to read." },
    {
      name: "className",
      type: "string | (values) => string",
      default: '"flex flex-row gap-1 ..."',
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
      description:
        "The label after the default glyph, or a function that draws the whole content (give it aria-label).",
    },
    { name: "ref", type: "Ref<DirectHandle>", description: "The radio's host element." },
  ],
  renderProps: [
    { name: "isSelected", type: "boolean", description: "The radio is selected." },
    { name: "isHovered", type: "boolean", description: "The pointer is over the radio." },
    {
      name: "isPressed",
      type: "boolean",
      description: "A mouse button is held on it (data-pressed).",
    },
    { name: "isFocused", type: "boolean", description: "It holds focus." },
    { name: "isFocusVisible", type: "boolean", description: "It holds focus by keyboard." },
    { name: "isDisabled", type: "boolean", description: "It is disabled." },
    { name: "isReadOnly", type: "boolean", description: "Its group is read only." },
    { name: "isInvalid", type: "boolean", description: "Its group is invalid." },
    { name: "isRequired", type: "boolean", description: "Its group is required." },
  ],
  dataAttributes: [
    { name: "data-selected", description: "Present while selected." },
    { name: "data-hovered", description: "Present while the pointer is over it." },
    { name: "data-focused", description: "Present while it holds focus." },
    { name: "data-focus-visible", description: "Present while it holds focus by keyboard." },
    { name: "data-disabled", description: "Present while disabled." },
  ],
  keys: [
    { key: "Space", action: "Selects the radio." },
    { key: "Arrow keys", action: "Select the neighbouring radio of the group, wrapping." },
  ],
  a11y: {
    role: "radio",
    name: "its label text, else aria-label",
    states: ["checked", "disabled"],
    notes: [
      "Enter does not select, as in React Aria.",
      "A Radio outside a RadioGroup throws.",
      "Read-only, invalid and required come from the group and are styling states only.",
    ],
  },
  source: `const Demo = () =>
  createElement(
    RadioGroup,
    { "aria-label": "Plan", defaultValue: "pro" },
    createElement(Radio, { value: "free" }, "Free"),
    createElement(Radio, { value: "pro" }, "Pro"),
    createElement(Radio, { value: "team", isDisabled: true }, "Team"),
  );`,
} satisfies ComponentDoc;
