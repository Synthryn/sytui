import type { ComponentDoc } from "../shared/doc.ts";
import { Badge } from "@synthryn/sytui";

// #region demo
const Demo = () => (
  <div className="flex flex-row flex-wrap gap-[2ch]">
    <Badge>New</Badge>
    <Badge variant="secondary">Draft</Badge>
    <Badge variant="destructive">Failed</Badge>
    <Badge variant="outline">Archived</Badge>
  </div>
);
// #endregion

const doc: ComponentDoc = {
  name: "Badge",
  slug: "badge",
  group: "Status",
  description: "A short status word beside the thing it describes. It is read, not pressed.",
  Demo,
  props: [
    {
      name: "variant",
      type: '"default" | "secondary" | "destructive" | "outline"',
      default: '"default"',
      description: "How much the word stands out.",
    },
    { name: "className", type: "string", description: "Classes merged over the defaults." },
    { name: "children", type: "ReactNode", description: "The status word." },
  ],
  renderProps: [],
  dataAttributes: [],
  keys: [],
  a11y: {
    role: "none",
    name: "its text",
    states: [],
    notes: ["Say the status in words; the color only repeats it."],
  },
  source: `const Demo = () => (
  <div className="flex flex-row flex-wrap gap-[2ch]">
    <Badge>New</Badge>
    <Badge variant="secondary">Draft</Badge>
    <Badge variant="destructive">Failed</Badge>
    <Badge variant="outline">Archived</Badge>
  </div>
);`,
};

export default doc;
