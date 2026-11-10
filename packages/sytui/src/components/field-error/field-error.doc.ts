import { createElement } from "react";
import type { ComponentDoc } from "../shared/doc.ts";
import { Label } from "../label/label.ts";
import { Input } from "../text-field/input.ts";
import { TextField } from "../text-field/text-field.ts";
import { FieldError } from "./field-error.ts";

// #region demo
const Demo = () =>
  createElement(
    TextField,
    { isInvalid: true, defaultValue: "ada@" },
    createElement(Label, null, "Email"),
    createElement(Input),
    createElement(FieldError, null, "Enter a valid email address"),
  );
// #endregion

export default {
  name: "FieldError",
  slug: "field-error",
  group: "Forms",
  description:
    "The error of an invalid field, announced politely and linked to the control. It renders nothing while the field is valid.",
  Demo,
  props: [
    {
      name: "id",
      type: "string",
      description: "Element id; a field supplies one so the control can reference the error.",
    },
    {
      name: "className",
      type: "string | (values) => string",
      default: '"text-destructive"',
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
      description: "Replaces the joined validation errors.",
    },
    { name: "ref", type: "Ref<DirectHandle>", description: "The error's host element." },
  ],
  renderProps: [
    { name: "isInvalid", type: "boolean", description: "Whether the field is invalid." },
    {
      name: "validationErrors",
      type: "readonly string[]",
      description: "The messages of the field.",
    },
  ],
  dataAttributes: [{ name: "data-invalid", description: "Present while the field is invalid." }],
  keys: [],
  a11y: {
    role: "status",
    name: "its text",
    states: [],
    notes: [
      "A polite live region: the message is announced when it appears.",
      "The control references it through aria-describedby.",
    ],
  },
  source: `const Demo = () =>
  createElement(
    TextField,
    { isInvalid: true, defaultValue: "ada@" },
    createElement(Label, null, "Email"),
    createElement(Input),
    createElement(FieldError, null, "Enter a valid email address"),
  );`,
} satisfies ComponentDoc;
