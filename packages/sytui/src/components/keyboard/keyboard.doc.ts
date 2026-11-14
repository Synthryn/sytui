import { createElement } from "react";
import type { ComponentDoc } from "../shared/doc.ts";
import { Keyboard } from "./keyboard.ts";

// #region demo
const Demo = () => createElement(Keyboard, null, "Ctrl+K");
// #endregion

export default {
  name: "Keyboard",
  slug: "keyboard",
  group: "Typography",
  description:
    "A key legend such as Ctrl+K, drawn as a keycap. KeyboardContext lets a parent supply its props.",
  Demo,
  props: [
    { name: "id", type: "string", description: "Element id." },
    {
      name: "slot",
      type: "string | null",
      description: "Names the slot of KeyboardContext to read; null opts out.",
    },
    {
      name: "className",
      type: "string | (values) => string",
      default: '"bg-muted text-muted-foreground px-1 w-fit"',
      description: "Replaces the default utilities.",
    },
    {
      name: "style",
      type: "CSSProperties | (values) => CSSProperties",
      description: "Inline declarations.",
    },
    { name: "children", type: "ReactNode | (values) => ReactNode", description: "The key text." },
    { name: "ref", type: "Ref<DirectHandle>", description: "The keycap's host element." },
  ],
  renderProps: [],
  dataAttributes: [],
  keys: [],
  a11y: {
    role: "none (text)",
    name: "n/a",
    states: [],
    notes: ["Publishes nothing to accessibility."],
  },
  source: `const Demo = () => createElement(Keyboard, null, "Ctrl+K");`,
} satisfies ComponentDoc;
