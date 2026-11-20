import type { ComponentDoc } from "../shared/doc.ts";
import { Keyboard } from "sytui";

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
      default: '"bg-secondary text-secondary-foreground font-bold rounded-md px-2 w-fit"',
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
  source: `const Demo = () => <Keyboard>Ctrl+K</Keyboard>;`,
};

export default doc;
