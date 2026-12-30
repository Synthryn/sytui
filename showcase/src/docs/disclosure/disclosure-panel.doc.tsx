import type { ComponentDoc } from "../shared/doc.ts";
import { Button, Disclosure, DisclosurePanel } from "@synthryn/sytui";

// #region demo
const Demo = () => (
  <Disclosure defaultExpanded>
    <Button slot="trigger">Changelog</Button>
    <DisclosurePanel role="region">Fixed the cursor jump</DisclosurePanel>
  </Disclosure>
);
// #endregion

const doc: ComponentDoc = {
  name: "DisclosurePanel",
  slug: "disclosure-panel",
  group: "Layout",
  description:
    "The content of a Disclosure. It is mounted while the disclosure is open and named by its trigger.",
  Demo,
  props: [
    {
      name: "role",
      type: '"group" | "region"',
      default: '"group"',
      description: "The role the panel is published with.",
    },
    {
      name: "className",
      type: "string | (values) => string",
      description: "A string adds to the default utilities; a function replaces them.",
    },
    {
      name: "style",
      type: "CSSProperties | (values) => CSSProperties",
      description: "Inline declarations.",
    },
    {
      name: "children",
      type: "ReactNode | (values) => ReactNode",
      description: "The panel's content.",
    },
    { name: "ref", type: "Ref<DirectHandle>", description: "The panel's host element." },
  ],
  renderProps: [],
  dataAttributes: [],
  keys: [],
  a11y: {
    role: "group",
    name: "The text of the trigger",
    states: [],
    notes: ["Named through aria-labelledby on the trigger; a collapsed panel is not mounted."],
  },
  source: `const Demo = () => (
  <Disclosure defaultExpanded>
    <Button slot="trigger">Changelog</Button>
    <DisclosurePanel role="region">Fixed the cursor jump</DisclosurePanel>
  </Disclosure>
);`,
};

export default doc;
