import { createElement } from "react";
import type { ComponentDoc } from "../shared/doc.ts";
import { Button } from "../button/button.ts";
import { Disclosure } from "./disclosure.ts";
import { DisclosurePanel } from "./disclosure-panel.ts";

// #region demo
const Demo = () =>
  createElement(
    Disclosure,
    { defaultExpanded: true },
    createElement(Button, { slot: "trigger" }, "Changelog"),
    createElement(DisclosurePanel, { role: "region" }, "Fixed the cursor jump"),
  );
// #endregion

export default {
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
      description: "Replaces the default utilities.",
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
  source: `const Demo = () =>
  createElement(
    Disclosure,
    { defaultExpanded: true },
    createElement(Button, { slot: "trigger" }, "Changelog"),
    createElement(DisclosurePanel, { role: "region" }, "Fixed the cursor jump"),
  );`,
} satisfies ComponentDoc;
