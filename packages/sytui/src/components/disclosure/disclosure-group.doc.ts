import { createElement } from "react";
import type { ComponentDoc } from "../shared/doc.ts";
import { Button } from "../button/button.ts";
import { Disclosure } from "./disclosure.ts";
import { DisclosureGroup } from "./disclosure-group.ts";
import { DisclosurePanel } from "./disclosure-panel.ts";

// #region demo
const Demo = () =>
  createElement(
    DisclosureGroup,
    { defaultExpandedKeys: ["shipping"] },
    createElement(
      Disclosure,
      { id: "shipping" },
      createElement(Button, { slot: "trigger" }, "Shipping"),
      createElement(DisclosurePanel, null, "Ships in two days"),
    ),
    createElement(
      Disclosure,
      { id: "returns" },
      createElement(Button, { slot: "trigger" }, "Returns"),
      createElement(DisclosurePanel, null, "Free within 30 days"),
    ),
  );
// #endregion

export default {
  name: "DisclosureGroup",
  slug: "disclosure-group",
  group: "Layout",
  description:
    "A stack of Disclosures where opening one closes the others, or all stay open with allowsMultipleExpanded. Each trigger is its own Tab stop.",
  Demo,
  variants: [
    {
      title: "Several open at once, disabled",
      Demo: () =>
        createElement(
          DisclosureGroup,
          { allowsMultipleExpanded: true, isDisabled: true, defaultExpandedKeys: ["a", "b"] },
          createElement(
            Disclosure,
            { id: "a" },
            createElement(Button, { slot: "trigger" }, "First"),
            createElement(DisclosurePanel, null, "One"),
          ),
          createElement(
            Disclosure,
            { id: "b" },
            createElement(Button, { slot: "trigger" }, "Second"),
            createElement(DisclosurePanel, null, "Two"),
          ),
        ),
    },
  ],
  props: [
    { name: "id", type: "string", description: "Element id." },
    {
      name: "allowsMultipleExpanded",
      type: "boolean",
      default: "false",
      description: "Several disclosures can be open at once.",
    },
    {
      name: "isDisabled",
      type: "boolean",
      default: "false",
      description: "Disables every disclosure of the group.",
    },
    {
      name: "expandedKeys",
      type: "Iterable<Key>",
      description: "The ids of the open disclosures (controlled).",
    },
    {
      name: "defaultExpandedKeys",
      type: "Iterable<Key>",
      description: "The ids of the disclosures open at first (uncontrolled).",
    },
    {
      name: "onExpandedChange",
      type: "(keys: Set<Key>) => void",
      description: "Called with the ids of the open disclosures when one opens or closes.",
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
      description: "Disclosures, each with an id.",
    },
    { name: "ref", type: "Ref<DirectHandle>", description: "The group's host element." },
  ],
  renderProps: [{ name: "isDisabled", type: "boolean", description: "The group is disabled." }],
  dataAttributes: [{ name: "data-disabled", description: "The group is disabled." }],
  keys: [
    { key: "Tab", action: "Moves to the next trigger; there is no arrow navigation." },
    { key: "Enter / Space", action: "Opens or closes the disclosure of the focused trigger." },
  ],
  a11y: {
    role: "button",
    name: "Each trigger's text",
    states: ["expanded", "disabled"],
    notes: ["The group itself publishes nothing; every disclosure is a `button` and its `group`."],
  },
  source: `const Demo = () =>
  createElement(
    DisclosureGroup,
    { defaultExpandedKeys: ["shipping"] },
    createElement(
      Disclosure,
      { id: "shipping" },
      createElement(Button, { slot: "trigger" }, "Shipping"),
      createElement(DisclosurePanel, null, "Ships in two days"),
    ),
    createElement(
      Disclosure,
      { id: "returns" },
      createElement(Button, { slot: "trigger" }, "Returns"),
      createElement(DisclosurePanel, null, "Free within 30 days"),
    ),
  );`,
} satisfies ComponentDoc;
