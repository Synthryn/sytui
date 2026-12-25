import type { ComponentDoc } from "../shared/doc.ts";
import { Skeleton } from "@synthryn/sytui";

// #region demo
const Demo = () => (
  <div className="flex flex-col gap-2">
    <Skeleton className="w-[20ch]" />
    <Skeleton className="w-[12ch]" />
  </div>
);
// #endregion

const doc: ComponentDoc = {
  name: "Skeleton",
  slug: "skeleton",
  group: "Status",
  description:
    "A pulsing block in the place of content that is still loading. Size it like the content it stands for.",
  Demo,
  props: [
    {
      name: "className",
      type: "string",
      description: "The size and shape of the content it stands for.",
    },
    { name: "ref", type: "Ref<DirectHandle>", description: "The host element." },
  ],
  renderProps: [],
  dataAttributes: [],
  keys: [],
  a11y: {
    role: "none",
    name: "none; it is hidden from assistive technology",
    states: [],
    notes: ["Announce the loading state on the region that holds it."],
  },
  source: `const Demo = () => (
  <div className="flex flex-col gap-2">
    <Skeleton className="w-[20ch]" />
    <Skeleton className="w-[12ch]" />
  </div>
);`,
};

export default doc;
