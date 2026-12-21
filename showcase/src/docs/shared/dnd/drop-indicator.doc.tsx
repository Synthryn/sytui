import { DropIndicator } from "@synthryn/sytui";
import type { ComponentDoc } from "../doc.ts";

// #region demo
const Demo = () => (
  <div className="flex flex-col">
    <span>Apple</span>
    <DropIndicator target={{ type: "item", key: "banana", dropPosition: "before" }} />
    <span>Banana</span>
  </div>
);
// #endregion

// #region variant: Drop zone
const DropZone = () => <DropIndicator target={{ type: "root" }} />;
// #endregion

// #region variant: Custom content
const CustomContent = () => (
  <DropIndicator
    target={{ type: "item", key: "banana", dropPosition: "after" }}
    className="text-primary"
  >
    <span>──── drop here ────</span>
  </DropIndicator>
);
// #endregion

const doc: ComponentDoc = {
  name: "DropIndicator",
  slug: "drop-indicator",
  group: "Selection",
  description:
    'The mark of a drop position, rendered by a collection that takes drops: a thin line between two items, or a "Drop here" label for a drop on the collection itself. Use it from `renderDropIndicator` to restyle the default.',
  Demo,
  variants: [
    {
      title: "Drop zone",
      Demo: DropZone,
      source: `const DropZone = () => <DropIndicator target={{ type: "root" }} />;`,
    },
    {
      title: "Custom content",
      Demo: CustomContent,
      source: `const CustomContent = () => (
  <DropIndicator
    target={{ type: "item", key: "banana", dropPosition: "after" }}
    className="text-primary"
  >
    <span>──── drop here ────</span>
  </DropIndicator>
);`,
    },
  ],
  props: [
    {
      name: "target",
      type: "DropTarget",
      description:
        "The position it stands for. Inside a collection it shows only while the drag would drop there; outside one it always shows.",
    },
    {
      name: "className",
      type: "string | (values) => string",
      default:
        '"h-0 border-t-2 border-primary" | "w-0 h-full border-l-2 border-primary" | "px-2 text-primary"',
      description:
        "Replaces the default utilities (a line between rows, between columns, or the drop-zone label).",
    },
    {
      name: "style",
      type: "CSSProperties | (values) => CSSProperties",
      description: "Inline declarations.",
    },
    {
      name: "children",
      type: "ReactNode | (values) => ReactNode",
      description: 'Content of the indicator; the drop-zone default is "Drop here".',
    },
  ],
  renderProps: [
    { name: "isDropTarget", type: "boolean", description: "The drag would drop here." },
  ],
  dataAttributes: [{ name: "data-drop-target", description: "The drag would drop here." }],
  keys: [],
  a11y: {
    role: "group",
    name: "Insert before/after <item>, from the collection",
    states: [],
    notes: [
      "A collection announces each keyboard drop target through its live status as the arrow keys move between them.",
    ],
  },
  source: `const Demo = () => (
  <div className="flex flex-col">
    <span>Apple</span>
    <DropIndicator target={{ type: "item", key: "banana", dropPosition: "before" }} />
    <span>Banana</span>
  </div>
);`,
};

export default doc;
