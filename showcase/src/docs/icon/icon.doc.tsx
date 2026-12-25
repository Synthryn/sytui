import type { ComponentDoc } from "../shared/doc.ts";
import { Icon, ICON_NAMES } from "@synthryn/sytui";

// #region demo
const Demo = () => (
  <div className="flex flex-row flex-wrap gap-[2ch]">
    {ICON_NAMES.map((name) => (
      <Icon key={name} name={name} />
    ))}
  </div>
);
// #endregion

// #region variant: With text
const WithText = () => (
  <div className="flex flex-col">
    <div className="flex flex-row gap-[1ch] text-primary">
      <Icon name="check" />
      <span>Saved</span>
    </div>
    <div className="flex flex-row gap-[1ch] text-destructive">
      <Icon name="error" />
      <span>Could not save</span>
    </div>
  </div>
);
// #endregion

const doc: ComponentDoc = {
  name: "Icon",
  slug: "icon",
  group: "Media",
  description:
    "A bundled icon in the color of the text around it. It is vector artwork on a graphics terminal and one plain character on cells.",
  Demo,
  variants: [
    {
      title: "With text",
      Demo: WithText,
      source: `const WithText = () => (
  <div className="flex flex-col">
    <div className="flex flex-row gap-[1ch] text-primary">
      <Icon name="check" />
      <span>Saved</span>
    </div>
    <div className="flex flex-row gap-[1ch] text-destructive">
      <Icon name="error" />
      <span>Could not save</span>
    </div>
  </div>
);`,
    },
  ],
  props: [
    { name: "name", type: "IconName", description: "One of `ICON_NAMES`." },
    {
      name: "label",
      type: "string",
      description: "Accessible name. Without one the icon is decoration.",
    },
    {
      name: "glyph",
      type: "string",
      description: "Your own character for the cell route, one or two cells wide.",
    },
    {
      name: "size",
      type: "number",
      default: "1",
      description: "Rows it takes, 1 to 64; it is twice as many cells wide.",
    },
    { name: "className", type: "string", description: "Classes merged over the defaults." },
    { name: "ref", type: "Ref<DirectHandle>", description: "The host element." },
  ],
  renderProps: [],
  dataAttributes: [],
  keys: [],
  a11y: {
    role: "img with a label, otherwise none",
    name: "label",
    states: [],
    notes: ["Leave `label` out when the text beside the icon says the same."],
  },
  source: `const Demo = () => (
  <div className="flex flex-row flex-wrap gap-[2ch]">
    {ICON_NAMES.map((name) => (
      <Icon key={name} name={name} />
    ))}
  </div>
);`,
};

export default doc;
