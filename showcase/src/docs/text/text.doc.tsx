import type { ComponentDoc } from "../shared/doc.ts";
import { Link, Text } from "@synthryn/sytui";

// #region demo
const Demo = () => (
  <div className="flex flex-col">
    <Text className="text-xs">text-xs</Text>
    <Text className="text-sm">text-sm</Text>
    <Text className="text-base">text-base</Text>
    <Text className="text-lg">text-lg</Text>
    <Text className="text-xl">text-xl</Text>
    <Text className="text-2xl">text-2xl</Text>
    <Text className="text-3xl">text-3xl</Text>
    <Text className="text-4xl">text-4xl</Text>
    <Text className="text-5xl">text-5xl</Text>
    <Text className="text-6xl">text-6xl</Text>
    <Text className="text-7xl">text-7xl</Text>
    <Text className="text-8xl">text-8xl</Text>
    <Text className="text-9xl">text-9xl</Text>
  </div>
);
// #endregion

// #region variant: Description slot
const DescriptionSlot = () => (
  <Text slot="description">Shown muted when a field provides the slot</Text>
);
// #endregion

// #region variant: Weights and styles
const WeightsAndStyles = () => (
  <div className="flex flex-col">
    <Text className="font-light">Light</Text>
    <Text className="font-normal">Normal</Text>
    <Text className="font-medium">Medium</Text>
    <Text className="font-semibold">Semibold</Text>
    <Text className="font-bold">Bold</Text>
    <Text className="italic">Italic</Text>
    <Text className="underline">Underline</Text>
    <Text className="line-through">Strikethrough</Text>
    <code>Code</code>
  </div>
);
// #endregion

// #region variant: Links and lists
const LinksAndLists = () => (
  <div className="flex flex-col gap-1">
    <Link onPress={() => undefined}>A link</Link>
    <ul>
      <li>First</li>
      <li>Second</li>
    </ul>
  </div>
);
// #endregion

const doc: ComponentDoc = {
  name: "Text",
  slug: "text",
  group: "Typography",
  description:
    'Themed text. In a field, slot="description" describes the control through aria-describedby.',
  Demo,
  variants: [
    {
      title: "Description slot",
      Demo: DescriptionSlot,
      source: `const DescriptionSlot = () => (
  <Text slot="description">Shown muted when a field provides the slot</Text>
);`,
    },
    {
      title: "Weights and styles",
      Demo: WeightsAndStyles,
      source: `const WeightsAndStyles = () => (
  <div className="flex flex-col">
    <Text className="font-light">Light</Text>
    <Text className="font-normal">Normal</Text>
    <Text className="font-medium">Medium</Text>
    <Text className="font-semibold">Semibold</Text>
    <Text className="font-bold">Bold</Text>
    <Text className="italic">Italic</Text>
    <Text className="underline">Underline</Text>
    <Text className="line-through">Strikethrough</Text>
    <code>Code</code>
  </div>
);`,
    },
    {
      title: "Links and lists",
      Demo: LinksAndLists,
      source: `const LinksAndLists = () => (
  <div className="flex flex-col gap-1">
    <Link onPress={() => undefined}>A link</Link>
    <ul>
      <li>First</li>
      <li>Second</li>
    </ul>
  </div>
);`,
    },
  ],
  props: [
    { name: "id", type: "string", description: "Element id." },
    {
      name: "slot",
      type: "string | null",
      description: '"description" and "errorMessage" are filled by the enclosing field.',
    },
    {
      name: "selectable",
      type: "boolean",
      description: "Lets the pointer select this text. Default false.",
    },
    {
      name: "className",
      type: "string | (values) => string",
      default: '"text-foreground"',
      description: "A string adds to the default utilities; a function replaces them.",
    },
    {
      name: "style",
      type: "CSSProperties | (values) => CSSProperties",
      description: "Inline declarations.",
    },
    { name: "children", type: "ReactNode | (values) => ReactNode", description: "The text." },
    { name: "ref", type: "Ref<DirectHandle>", description: "The text's host element." },
  ],
  renderProps: [],
  dataAttributes: [],
  keys: [],
  a11y: {
    role: "none (text)",
    name: "n/a",
    states: [],
    notes: [
      "A description slot is exposed as the control's accessible description, not as a node of its own.",
    ],
  },
  source: `const Demo = () => (
  <div className="flex flex-col">
    <Text className="text-xs">text-xs</Text>
    <Text className="text-sm">text-sm</Text>
    <Text className="text-base">text-base</Text>
    <Text className="text-lg">text-lg</Text>
    <Text className="text-xl">text-xl</Text>
    <Text className="text-2xl">text-2xl</Text>
    <Text className="text-3xl">text-3xl</Text>
    <Text className="text-4xl">text-4xl</Text>
    <Text className="text-5xl">text-5xl</Text>
    <Text className="text-6xl">text-6xl</Text>
    <Text className="text-7xl">text-7xl</Text>
    <Text className="text-8xl">text-8xl</Text>
    <Text className="text-9xl">text-9xl</Text>
  </div>
);`,
};

export default doc;
