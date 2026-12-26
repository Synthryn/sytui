import type { ComponentDoc } from "../shared/doc.ts";
import { ScrollPanel } from "@synthryn/sytui";

// #region demo
const Demo = () => (
  <div className="flex flex-col w-[24ch] h-[128px]">
    <ScrollPanel>
      {Array.from({ length: 30 }, (_, row) => (
        <span key={row}>Line {row + 1}</span>
      ))}
    </ScrollPanel>
  </div>
);
// #endregion

const doc: ComponentDoc = {
  name: "ScrollPanel",
  slug: "scroll-panel",
  group: "Layout",
  description:
    "A scrolling column with a scrollbar whose thumb can be dragged. A press beside the thumb pages toward it.",
  Demo,
  props: [
    {
      name: "className",
      type: "string",
      description: "Adds to the classes of the scrolling column.",
    },
    {
      name: "contentKey",
      type: "string",
      description: "A change starts the reader at the top, without remounting the content.",
    },
    {
      name: "visit",
      type: "number",
      description: "Like contentKey, for showing the same content again.",
    },
    { name: "ref", type: "Ref<DirectHandle>", description: "The scrolling element." },
    { name: "children", type: "ReactNode", description: "The content." },
  ],
  renderProps: [],
  dataAttributes: [],
  keys: [],
  a11y: {
    role: "generic",
    name: "none",
    states: [],
    notes: [
      "The scrollbar is hidden from assistive technology; the keyboard and the wheel scroll the content.",
    ],
  },
  source: `const Demo = () => (
  <div className="flex flex-col w-[24ch] h-[128px]">
    <ScrollPanel>
      {Array.from({ length: 30 }, (_, row) => (
        <span key={row}>Line {row + 1}</span>
      ))}
    </ScrollPanel>
  </div>
);`,
};

export default doc;
