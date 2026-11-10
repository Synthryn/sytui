import { createElement } from "react";
import type { ComponentDoc } from "../shared/doc.ts";
import { Input } from "../text-field/input.ts";
import { TextField } from "../text-field/text-field.ts";
import { Label } from "./label.ts";

// #region demo
const Demo = () =>
  createElement(
    TextField,
    null,
    createElement(Label, null, "Email"),
    createElement(Input, { placeholder: "you@example.com" }),
  );
// #endregion

export default {
  name: "Label",
  slug: "label",
  group: "Forms",
  description:
    "The visible name of a field. Inside a field it names the control through aria-labelledby, and pressing it focuses the control.",
  Demo,
  props: [
    {
      name: "id",
      type: "string",
      description: "Element id; a field sets it so the control can reference the label.",
    },
    {
      name: "slot",
      type: "string | null",
      description: "Names the slot of LabelContext to read; null opts out.",
    },
    {
      name: "onPointerDown",
      type: "(event) => void",
      description: "Replaces the press-to-focus behaviour of a field.",
    },
    {
      name: "className",
      type: "string | (values) => string",
      default: '"text-foreground font-medium"',
      description: "Replaces the default utilities.",
    },
    {
      name: "style",
      type: "CSSProperties | (values) => CSSProperties",
      description: "Inline declarations.",
    },
    { name: "children", type: "ReactNode | (values) => ReactNode", description: "The label text." },
    { name: "ref", type: "Ref<DirectHandle>", description: "The label's host element." },
  ],
  renderProps: [],
  dataAttributes: [],
  keys: [],
  a11y: {
    role: "none (text)",
    name: "n/a",
    states: [],
    notes: [
      "The control it labels reports the label text as its accessible name.",
      "Pressing the label moves focus to the control without making the label a button.",
    ],
  },
  source: `const Demo = () =>
  createElement(
    TextField,
    null,
    createElement(Label, null, "Email"),
    createElement(Input, { placeholder: "you@example.com" }),
  );`,
} satisfies ComponentDoc;
