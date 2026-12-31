import type { ComponentDoc } from "../shared/doc.ts";
import { Button, Disclosure, DisclosurePanel, Icon } from "@synthryn/sytui";

// #region demo
const Demo = () => (
  <Disclosure defaultExpanded>
    {({ isExpanded }) => (
      <>
        <Button slot="trigger">
          <div className="flex flex-row gap-1">
            <Icon name={isExpanded ? "chevron-down" : "chevron-right"} />
            <span>Details</span>
          </div>
        </Button>
        <DisclosurePanel className="pl-[5ch]">Built on Tuesday, 4 files changed</DisclosurePanel>
      </>
    )}
  </Disclosure>
);
// #endregion

// #region variant: Collapsed
const CollapsedExample = () => (
  <Disclosure>
    {({ isExpanded }) => (
      <>
        <Button slot="trigger">
          <div className="flex flex-row gap-1">
            <Icon name={isExpanded ? "chevron-down" : "chevron-right"} />
            <span>More</span>
          </div>
        </Button>
        <DisclosurePanel className="pl-[5ch]">Hidden until opened</DisclosurePanel>
      </>
    )}
  </Disclosure>
);
// #endregion

// #region variant: Disabled
const DisabledExample = () => (
  <Disclosure isDisabled>
    {({ isExpanded }) => (
      <>
        <Button slot="trigger">
          <div className="flex flex-row gap-1">
            <Icon name={isExpanded ? "chevron-down" : "chevron-right"} />
            <span>Locked</span>
          </div>
        </Button>
        <DisclosurePanel className="pl-[5ch]">Not reachable</DisclosurePanel>
      </>
    )}
  </Disclosure>
);
// #endregion

const doc: ComponentDoc = {
  name: "Disclosure",
  slug: "disclosure",
  group: "Layout",
  description:
    "A trigger and a panel it expands and collapses. The Button with slot trigger toggles the panel with Enter, Space or a press.",
  Demo,
  variants: [
    {
      title: "Collapsed",
      Demo: CollapsedExample,
      source: `const CollapsedExample = () => (
  <Disclosure>
    {({ isExpanded }) => (
      <>
        <Button slot="trigger">
          <div className="flex flex-row gap-1">
            <Icon name={isExpanded ? "chevron-down" : "chevron-right"} />
            <span>More</span>
          </div>
        </Button>
        <DisclosurePanel className="pl-[5ch]">Hidden until opened</DisclosurePanel>
      </>
    )}
  </Disclosure>
);`,
    },
    {
      title: "Disabled",
      Demo: DisabledExample,
      source: `const DisabledExample = () => (
  <Disclosure isDisabled>
    {({ isExpanded }) => (
      <>
        <Button slot="trigger">
          <div className="flex flex-row gap-1">
            <Icon name={isExpanded ? "chevron-down" : "chevron-right"} />
            <span>Locked</span>
          </div>
        </Button>
        <DisclosurePanel className="pl-[5ch]">Not reachable</DisclosurePanel>
      </>
    )}
  </Disclosure>
);`,
    },
  ],
  props: [
    {
      name: "id",
      type: "Key",
      description: "The key a DisclosureGroup tracks this disclosure by.",
    },
    { name: "isExpanded", type: "boolean", description: "Whether it is open (controlled)." },
    {
      name: "defaultExpanded",
      type: "boolean",
      default: "false",
      description: "Whether it starts open (uncontrolled).",
    },
    {
      name: "onExpandedChange",
      type: "(isExpanded: boolean) => void",
      description: "Called when it opens or closes.",
    },
    {
      name: "isDisabled",
      type: "boolean",
      default: "false",
      description: "The trigger cannot be pressed.",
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
      description: 'A Button with slot="trigger" and a DisclosurePanel.',
    },
    { name: "ref", type: "Ref<DirectHandle>", description: "The disclosure's host element." },
  ],
  renderProps: [
    { name: "isExpanded", type: "boolean", description: "The panel is open." },
    { name: "isDisabled", type: "boolean", description: "The disclosure is disabled." },
    { name: "state", type: '"expanded" | "collapsed"', description: "Whether the panel is open." },
  ],
  dataAttributes: [
    { name: "data-expanded", description: "The panel is open." },
    { name: "data-state", description: "expanded or collapsed." },
    { name: "data-disabled", description: "The disclosure is disabled." },
  ],
  keys: [{ key: "Enter / Space", action: "Opens or closes the panel from the trigger." }],
  a11y: {
    role: "button",
    name: "The trigger's text",
    states: ["expanded", "disabled"],
    notes: [
      "The trigger is a `button` with aria-expanded; the open panel is a `group` named by it.",
      "A collapsed panel is not mounted.",
      "The trigger is a medium control (three rows, at least 48 px high); the whole header row is the pointer target.",
    ],
  },
  source: `const Demo = () => (
  <Disclosure defaultExpanded>
    {({ isExpanded }) => (
      <>
        <Button slot="trigger">
          <div className="flex flex-row gap-1">
            <Icon name={isExpanded ? "chevron-down" : "chevron-right"} />
            <span>Details</span>
          </div>
        </Button>
        <DisclosurePanel className="pl-[5ch]">Built on Tuesday, 4 files changed</DisclosurePanel>
      </>
    )}
  </Disclosure>
);`,
};

export default doc;
