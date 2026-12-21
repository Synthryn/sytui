import type { ComponentDoc } from "../shared/doc.ts";
import { Heading } from "@synthryn/sytui";

// #region demo
const Demo = () => (
  <div className="flex flex-col">
    <Heading level={1}>Heading 1</Heading>
    <Heading level={2}>Heading 2</Heading>
    <Heading level={3}>Heading 3</Heading>
    <Heading level={4}>Heading 4</Heading>
    <Heading level={5}>Heading 5</Heading>
    <Heading level={6}>Heading 6</Heading>
  </div>
);
// #endregion

const doc: ComponentDoc = {
  name: "Heading",
  slug: "heading",
  group: "Typography",
  description:
    "A heading-role text whose props a parent such as a dialog can supply through HeadingContext.",
  Demo,
  props: [
    { name: "id", type: "string", description: "Element id." },
    {
      name: "level",
      type: "1 | 2 | 3 | 4 | 5 | 6",
      default: "3",
      description: "Heading level, published as aria-level.",
    },
    {
      name: "slot",
      type: "string | null",
      description: "Names the slot of HeadingContext to read; null opts out.",
    },
    {
      name: "className",
      type: "string | (values) => string",
      default: '"text-foreground font-bold" plus text-3xl (level 1) to text-sm (level 6)',
      description: "Replaces the default utilities, including the level's text size.",
    },
    {
      name: "style",
      type: "CSSProperties | (values) => CSSProperties",
      description: "Inline declarations.",
    },
    {
      name: "children",
      type: "ReactNode | (values) => ReactNode",
      description: "The heading text.",
    },
    { name: "ref", type: "Ref<DirectHandle>", description: "The heading's host element." },
  ],
  renderProps: [],
  dataAttributes: [],
  keys: [],
  a11y: {
    role: "heading",
    name: "its text",
    states: [],
    notes: [
      "The level has no accessibility field in the contract; it is carried as aria-level for style evidence.",
    ],
  },
  source: `const Demo = () => (
  <div className="flex flex-col">
    <Heading level={1}>Heading 1</Heading>
    <Heading level={2}>Heading 2</Heading>
    <Heading level={3}>Heading 3</Heading>
    <Heading level={4}>Heading 4</Heading>
    <Heading level={5}>Heading 5</Heading>
    <Heading level={6}>Heading 6</Heading>
  </div>
);`,
};

export default doc;
