import { createElement } from "react";
import { Button } from "../button/button.ts";
import type { ComponentDoc } from "../shared/doc.ts";
import { Tag } from "./tag.ts";
import { TagGroup } from "./tag-group.ts";
import { TagList } from "./tag-list.ts";

// #region demo
const Demo = () =>
  createElement(
    TagGroup,
    {
      "aria-label": "Languages",
      selectionMode: "multiple",
      defaultSelectedKeys: ["ts"],
      disabledKeys: ["go"],
      onRemove: () => undefined,
    },
    createElement(
      TagList,
      { className: "flex flex-col gap-1" },
      createElement(Tag, { id: "ts", textValue: "TypeScript" }, "TypeScript"),
      createElement(
        Tag,
        { id: "rust", textValue: "Rust" },
        "Rust",
        createElement(Button, { slot: "remove" }, "x"),
      ),
      createElement(Tag, { id: "go", textValue: "Go" }, "Go"),
    ),
  );
// #endregion

export default {
  name: "Tag",
  slug: "tag",
  group: "Selection",
  description:
    'One tag of a TagList. Its id is the key; a Button with slot="remove" in its content removes it through the group\'s onRemove.',
  Demo,
  variants: [
    {
      title: "Reached by Tab from another control",
      Demo: () =>
        createElement(
          "view",
          { className: "flex flex-col" },
          createElement(Button, null, "Before"),
          createElement(
            TagGroup,
            { "aria-label": "Steps" },
            createElement(
              TagList,
              null,
              createElement(Tag, { id: "one" }, "One"),
              createElement(Tag, { id: "two" }, "Two"),
            ),
          ),
        ),
    },
  ],
  props: [
    { name: "id", type: "Key", description: "The tag's key; unique in the list." },
    {
      name: "textValue",
      type: "string",
      description: "The text typeahead matches when the children are not a string.",
    },
    { name: "aria-label", type: "string", description: "Names the tag when it has no text." },
    { name: "isDisabled", type: "boolean", description: "Not focusable and not selectable." },
    {
      name: "onAction",
      type: "() => void",
      description: "Runs when the tag is pressed or Enter is pressed on it.",
    },
    {
      name: "onHoverStart",
      type: "(event: StateEvent) => void",
      description: "The pointer enters the tag.",
    },
    {
      name: "onHoverEnd",
      type: "(event: StateEvent) => void",
      description: "The pointer leaves the tag.",
    },
    {
      name: "onHoverChange",
      type: "(isHovering: boolean) => void",
      description: "Hover started or ended.",
    },
    {
      name: "className",
      type: "string | (values) => string",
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
      description: "The tag's content.",
    },
  ],
  renderProps: [
    { name: "isHovered", type: "boolean", description: "The pointer is over the tag." },
    { name: "isPressed", type: "boolean", description: "A mouse button is held on the tag." },
    { name: "isSelected", type: "boolean", description: "The tag is selected." },
    { name: "isFocused", type: "boolean", description: "The tag has focus." },
    {
      name: "isFocusVisible",
      type: "boolean",
      description: "The tag has focus from the keyboard.",
    },
    { name: "isDisabled", type: "boolean", description: "The tag is disabled." },
    {
      name: "selectionMode",
      type: '"none" | "single" | "multiple"',
      description: "The list's selection mode.",
    },
    {
      name: "selectionBehavior",
      type: '"toggle" | "replace"',
      description: "The list's selection behavior.",
    },
    { name: "allowsSelection", type: "boolean", description: "A press can select the tag." },
    { name: "hasAction", type: "boolean", description: "A press or Enter runs an action." },
  ],
  dataAttributes: [
    { name: "data-hovered", description: "Present while the pointer is over the tag." },
    { name: "data-pressed", description: "Present while a mouse button is held on the tag." },
    { name: "data-selected", description: "Present while the tag is selected." },
    { name: "data-focused", description: "Present while the tag has focus." },
    {
      name: "data-focus-visible",
      description: "Present while the tag has focus from the keyboard.",
    },
    { name: "data-disabled", description: "Present while the tag is disabled." },
  ],
  keys: [
    { key: "Space", action: "Selects or toggles the tag." },
    {
      key: "Backspace / Delete",
      action: "Removes the tag, or every selected tag, when the group has onRemove.",
    },
  ],
  a11y: {
    role: "row",
    name: "text content or aria-label",
    states: ["disabled", "selected"],
    notes: [
      'The remove button is named "Remove" plus the tag\'s text and is off the Tab walk.',
      "After a removal focus moves to the tag that takes its place.",
    ],
  },
  source: `const Demo = () =>
  createElement(
    TagGroup,
    {
      "aria-label": "Languages",
      selectionMode: "multiple",
      defaultSelectedKeys: ["ts"],
      disabledKeys: ["go"],
      onRemove: () => undefined,
    },
    createElement(
      TagList,
      { className: "flex flex-col gap-1" },
      createElement(Tag, { id: "ts", textValue: "TypeScript" }, "TypeScript"),
      createElement(
        Tag,
        { id: "rust", textValue: "Rust" },
        "Rust",
        createElement(Button, { slot: "remove" }, "x"),
      ),
      createElement(Tag, { id: "go", textValue: "Go" }, "Go"),
    ),
  );`,
} satisfies ComponentDoc;
