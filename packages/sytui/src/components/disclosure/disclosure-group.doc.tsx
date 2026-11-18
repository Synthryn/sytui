import type { ComponentDoc } from "../shared/doc.ts";
import { Button } from "../button/button.ts";
import { Disclosure } from "./disclosure.ts";
import { DisclosureGroup } from "./disclosure-group.ts";
import { DisclosurePanel } from "./disclosure-panel.ts";

// #region demo
const Demo = () => (
  <DisclosureGroup defaultExpandedKeys={["shipping"]}>
    <Disclosure id="shipping">
      {({ isExpanded }) => (
        <>
          <Button slot="trigger">
            <span className="text-xl">{isExpanded ? "▾" : "▸"}</span> Shipping
          </Button>
          <DisclosurePanel>Ships in two days</DisclosurePanel>
        </>
      )}
    </Disclosure>
    <Disclosure id="returns">
      {({ isExpanded }) => (
        <>
          <Button slot="trigger">
            <span className="text-xl">{isExpanded ? "▾" : "▸"}</span> Returns
          </Button>
          <DisclosurePanel>Free within 30 days</DisclosurePanel>
        </>
      )}
    </Disclosure>
  </DisclosureGroup>
);
// #endregion

// #region variant: Several open at once, disabled
const SeveralOpenAtOnceDisabled = () => (
  <DisclosureGroup allowsMultipleExpanded isDisabled defaultExpandedKeys={["a", "b"]}>
    <Disclosure id="a">
      {({ isExpanded }) => (
        <>
          <Button slot="trigger">
            <span className="text-xl">{isExpanded ? "▾" : "▸"}</span> First
          </Button>
          <DisclosurePanel>One</DisclosurePanel>
        </>
      )}
    </Disclosure>
    <Disclosure id="b">
      {({ isExpanded }) => (
        <>
          <Button slot="trigger">
            <span className="text-xl">{isExpanded ? "▾" : "▸"}</span> Second
          </Button>
          <DisclosurePanel>Two</DisclosurePanel>
        </>
      )}
    </Disclosure>
  </DisclosureGroup>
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
      Demo: SeveralOpenAtOnceDisabled,
      source: `const SeveralOpenAtOnceDisabled = () => (
  <DisclosureGroup allowsMultipleExpanded isDisabled defaultExpandedKeys={["a", "b"]}>
    <Disclosure id="a">
      {({ isExpanded }) => (
        <>
          <Button slot="trigger">
            <span className="text-xl">{isExpanded ? "▾" : "▸"}</span> First
          </Button>
          <DisclosurePanel>One</DisclosurePanel>
        </>
      )}
    </Disclosure>
    <Disclosure id="b">
      {({ isExpanded }) => (
        <>
          <Button slot="trigger">
            <span className="text-xl">{isExpanded ? "▾" : "▸"}</span> Second
          </Button>
          <DisclosurePanel>Two</DisclosurePanel>
        </>
      )}
    </Disclosure>
  </DisclosureGroup>
);`,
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
  source: `const Demo = () => (
  <DisclosureGroup defaultExpandedKeys={["shipping"]}>
    <Disclosure id="shipping">
      {({ isExpanded }) => (
        <>
          <Button slot="trigger">
            <span className="text-xl">{isExpanded ? "▾" : "▸"}</span> Shipping
          </Button>
          <DisclosurePanel>Ships in two days</DisclosurePanel>
        </>
      )}
    </Disclosure>
    <Disclosure id="returns">
      {({ isExpanded }) => (
        <>
          <Button slot="trigger">
            <span className="text-xl">{isExpanded ? "▾" : "▸"}</span> Returns
          </Button>
          <DisclosurePanel>Free within 30 days</DisclosurePanel>
        </>
      )}
    </Disclosure>
  </DisclosureGroup>
);`,
} satisfies ComponentDoc;
