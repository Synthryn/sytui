import { createElement } from "react";
import type { ComponentDoc } from "../shared/doc.ts";
import { Button } from "../button/button.ts";
import { Label } from "../label/label.ts";
import { Input } from "../text-field/input.ts";
import { SearchField } from "./search-field.ts";

// #region demo
const Demo = () =>
  createElement(SearchField, {
    defaultValue: "kitty",
    onSubmit: () => undefined,
    className: "flex flex-col",
    children: ({ isEmpty }) => [
      createElement(Label, { key: "label" }, "Search"),
      createElement(
        "view",
        { key: "row", className: "flex" },
        createElement(Input, { placeholder: "Find a component" }),
        isEmpty
          ? null
          : createElement(Button, {
              className:
                "text-muted-foreground px-1 data-[hovered]:text-foreground data-[pressed]:text-primary",
              children: "✕",
            }),
      ),
    ],
  });
// #endregion

export default {
  name: "SearchField",
  slug: "search-field",
  group: "Text input",
  description:
    "A text field for queries: Escape clears it, Enter submits it and a Button inside it empties it.",
  Demo,
  variants: [
    {
      title: "Empty",
      Demo: () =>
        createElement(
          SearchField,
          { "aria-label": "Search" },
          createElement(Input, { placeholder: "Find a component" }),
        ),
    },
    {
      title: "Disabled and invalid",
      Demo: () =>
        createElement(
          SearchField,
          {
            "aria-label": "Search",
            isDisabled: true,
            isInvalid: true,
            isReadOnly: true,
            isRequired: true,
          },
          createElement(Input),
        ),
    },
  ],
  props: [
    { name: "value", type: "string", description: "The controlled value." },
    { name: "defaultValue", type: "string", description: "The initial value when uncontrolled." },
    {
      name: "onChange",
      type: "(value: string) => void",
      description: "Called with the edited or cleared value.",
    },
    {
      name: "onSubmit",
      type: "(value: string) => void",
      description: "Called with the value when Enter is pressed.",
    },
    {
      name: "onClear",
      type: "() => void",
      description: "Called when Escape or the clear Button emptied the value.",
    },
    {
      name: "name",
      type: "string",
      description: "The key of the value in the data a Form submits.",
    },
    {
      name: "isDisabled",
      type: "boolean",
      default: "false",
      description: "Blocks editing, clearing, focus and events.",
    },
    {
      name: "isReadOnly",
      type: "boolean",
      default: "false",
      description: "Keeps the value focusable but neither editable nor clearable.",
    },
    {
      name: "isRequired",
      type: "boolean",
      default: "false",
      description: "An empty value is invalid when native validation judges it.",
    },
    {
      name: "isInvalid",
      type: "boolean",
      description: "Marks the field invalid regardless of validate.",
    },
    {
      name: "validate",
      type: "(value: string) => string | string[] | true | null | undefined",
      description: "Returns the error message(s) of an invalid value.",
    },
    {
      name: "validationBehavior",
      type: '"native" | "aria"',
      default: '"native" (the Form default)',
      description:
        "Native holds errors back until blur, Enter or submit; aria shows them as the value changes.",
    },
    { name: "autoFocus", type: "boolean", description: "Focuses the input on mount." },
    {
      name: "slot",
      type: "string | null",
      description: "Names the slot of SearchFieldContext to read.",
    },
    {
      name: "className",
      type: "string | (values) => string",
      default: '"flex flex-col"',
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
        "Label, Input, a Button that clears, description and FieldError; a function receives isEmpty.",
    },
    { name: "ref", type: "Ref<DirectHandle>", description: "The field's root element." },
  ],
  renderProps: [
    { name: "isEmpty", type: "boolean", description: "The value is empty." },
    { name: "isDisabled", type: "boolean", description: "The field is disabled." },
    { name: "isInvalid", type: "boolean", description: "The field shows an error." },
    { name: "isReadOnly", type: "boolean", description: "The field is read-only." },
    { name: "isRequired", type: "boolean", description: "The field is required." },
  ],
  dataAttributes: [
    { name: "data-empty", description: "Present while the value is empty." },
    { name: "data-disabled", description: "Present while disabled." },
    { name: "data-invalid", description: "Present while an error shows." },
    { name: "data-readonly", description: "Present while read-only." },
    { name: "data-required", description: "Present while required." },
  ],
  keys: [
    {
      key: "Escape",
      action: "Clears a non-empty value; on an empty one it travels on to ancestors.",
    },
    { key: "Enter", action: "Calls onSubmit with the value and submits the enclosing Form." },
    { key: "Press the clear Button", action: "Clears the value and returns focus to the input." },
  ],
  a11y: {
    role: "searchbox",
    name: "its Label, else aria-label, else the placeholder",
    states: ["disabled", "value"],
    notes: [
      "A Button inside the field clears it through ButtonContext: it is named Clear search, Tab skips it and Escape clears from the keyboard.",
      "Render the clear Button only while isEmpty is false; the field does not hide it.",
      "Invalid, read-only and required are published as aria-* props only.",
    ],
  },
  source: `const Demo = () =>
  createElement(SearchField, {
    defaultValue: "kitty",
    onSubmit: () => undefined,
    className: "flex flex-col",
    children: ({ isEmpty }) => [
      createElement(Label, { key: "label" }, "Search"),
      createElement(
        "view",
        { key: "row", className: "flex" },
        createElement(Input, { placeholder: "Find a component" }),
        isEmpty
          ? null
          : createElement(Button, {
              className:
                "text-muted-foreground px-1 data-[hovered]:text-foreground data-[pressed]:text-primary",
              children: "✕",
            }),
      ),
    ],
  });`,
} satisfies ComponentDoc;
