import type { ComponentDoc } from "../shared/doc.ts";
import { Separator } from "@synthryn/sytui";

// #region demo
const Demo = () => (
  <div className="flex flex-col gap-1">
    <span>Above</span>
    <Separator aria-label="Section break" />
    <span>Below</span>
  </div>
);
// #endregion

// #region variant: Vertical
const VerticalExample = () => (
  <div className="flex flex-row items-center gap-2 h-8">
    <span>Left</span>
    <Separator orientation="vertical" />
    <span>Right</span>
  </div>
);
// #endregion

const doc: ComponentDoc = {
  name: "Separator",
  slug: "separator",
  group: "Layout",
  description: "A rule between groups of content, horizontal or vertical.",
  Demo,
  variants: [
    {
      title: "Vertical",
      Demo: VerticalExample,
      source: `const VerticalExample = () => (
  <div className="flex flex-row items-center gap-2 h-8">
    <span>Left</span>
    <Separator orientation="vertical" />
    <span>Right</span>
  </div>
);`,
    },
  ],
  props: [
    { name: "id", type: "string", description: "Element id." },
    {
      name: "orientation",
      type: '"horizontal" | "vertical"',
      default: '"horizontal"',
      description: "Direction of the rule.",
    },
    {
      name: "aria-label",
      type: "string",
      description: "Gives the separator an accessible name; without it nothing is published.",
    },
    {
      name: "slot",
      type: "string | null",
      description: "Names the slot of SeparatorContext to read.",
    },
    {
      name: "className",
      type: "string | (values) => string",
      default: '"w-full border-t border-border" | "self-stretch border-l border-border"',
      description: "A string adds to the default utilities; a function replaces them.",
    },
    {
      name: "style",
      type: "CSSProperties | (values) => CSSProperties",
      description: "Inline declarations.",
    },
    { name: "ref", type: "Ref<DirectHandle>", description: "The separator's host element." },
  ],
  renderProps: [
    {
      name: "orientation",
      type: '"horizontal" | "vertical"',
      description: "The resolved orientation.",
    },
  ],
  dataAttributes: [{ name: "data-orientation", description: "horizontal or vertical." }],
  keys: [],
  a11y: {
    role: "separator",
    name: "aria-label (optional)",
    states: [],
    notes: ["An unnamed separator is decorative and publishes nothing to the accessibility tree."],
  },
  source: `const Demo = () => (
  <div className="flex flex-col gap-1">
    <span>Above</span>
    <Separator aria-label="Section break" />
    <span>Below</span>
  </div>
);`,
};

export default doc;
