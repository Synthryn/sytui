import type { ComponentDoc } from "../shared/doc.ts";
import { Keyboard } from "@synthryn/sytui";

// #region demo
const Demo = () => <Keyboard>Ctrl+K</Keyboard>;
// #endregion

const doc: ComponentDoc = {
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
      default: '"w-fit rounded-md bg-muted px-2 text-foreground ring-1 ring-border"',
      description: "A string adds to the default utilities; a function replaces them.",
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
  source: `const Demo = () => <Keyboard>Ctrl+K</Keyboard>;`,
};

export default doc;
