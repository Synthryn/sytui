import type { ComponentDoc } from "../shared/doc.ts";
import { Button, HoverCard, HoverCardTrigger, Link, Text } from "@synthryn/sytui";

// #region demo
const Demo = () => (
  <HoverCardTrigger delay={300}>
    <Link>@ada</Link>
    <HoverCard aria-label="Ada Lovelace">
      <Text>Ada Lovelace wrote the first published program.</Text>
    </HoverCard>
  </HoverCardTrigger>
);
// #endregion

// #region variant: Above, with a link in the card
const Above = () => (
  <HoverCardTrigger delay={300}>
    <Button variant="secondary">Release 2.1</Button>
    <HoverCard placement="top">
      <Text>Shipped on Friday.</Text>
      <Link>Read the notes</Link>
    </HoverCard>
  </HoverCardTrigger>
);
// #endregion

// #region variant: Controlled and disabled
const Held = () => (
  <>
    <HoverCardTrigger isOpen={false}>
      <Link>@grace</Link>
      <HoverCard aria-label="Grace Hopper">
        <Text>Held closed by the app.</Text>
      </HoverCard>
    </HoverCardTrigger>
    <HoverCardTrigger isDisabled>
      <Link>@alan</Link>
      <HoverCard aria-label="Alan Turing">
        <Text>Never shown.</Text>
      </HoverCard>
    </HoverCardTrigger>
  </>
);
// #endregion

const doc: ComponentDoc = {
  name: "HoverCardTrigger",
  slug: "hover-card-trigger",
  group: "Layout",
  description:
    "Shows a HoverCard while its Link, Button or ToggleButton is pointed at or has keyboard focus. The card stays while pointed at or focused, and Escape closes it.",
  Demo,
  variants: [
    {
      title: "Controlled and disabled",
      Demo: Held,
      source: `const Held = () => (
  <>
    <HoverCardTrigger isOpen={false}>
      <Link>@grace</Link>
      <HoverCard aria-label="Grace Hopper">
        <Text>Held closed by the app.</Text>
      </HoverCard>
    </HoverCardTrigger>
    <HoverCardTrigger isDisabled>
      <Link>@alan</Link>
      <HoverCard aria-label="Alan Turing">
        <Text>Never shown.</Text>
      </HoverCard>
    </HoverCardTrigger>
  </>
);`,
    },
    {
      title: "Above, with a link in the card",
      Demo: Above,
      source: `const Above = () => (
  <HoverCardTrigger delay={300}>
    <Button variant="secondary">Release 2.1</Button>
    <HoverCard placement="top">
      <Text>Shipped on Friday.</Text>
      <Link>Read the notes</Link>
    </HoverCard>
  </HoverCardTrigger>
);`,
    },
  ],
  props: [
    {
      name: "delay",
      type: "number",
      default: "700",
      description: "Milliseconds of hover or focus before the card shows.",
    },
    {
      name: "closeDelay",
      type: "number",
      default: "300",
      description: "Milliseconds it stays after pointer and focus have left.",
    },
    { name: "isDisabled", type: "boolean", default: "false", description: "Never shows." },
    { name: "isOpen", type: "boolean", description: "Controlled open state." },
    { name: "defaultOpen", type: "boolean", description: "Initial open state." },
    {
      name: "onOpenChange",
      type: "(isOpen: boolean) => void",
      description: "Called when it asks to open or close.",
    },
    { name: "children", type: "ReactNode", description: "A trigger, then the HoverCard." },
  ],
  renderProps: [],
  dataAttributes: [],
  keys: [
    { key: "Tab", action: "Moves focus from the trigger into an open card." },
    { key: "Escape", action: "Closes the card." },
  ],
  a11y: {
    role: "group",
    name: "the card's aria-label or aria-labelledby",
    states: [],
    notes: ["The trigger names the open card through aria-describedby."],
  },
  source: `const Demo = () => (
  <HoverCardTrigger delay={300}>
    <Link>@ada</Link>
    <HoverCard aria-label="Ada Lovelace">
      <Text>Ada Lovelace wrote the first published program.</Text>
    </HoverCard>
  </HoverCardTrigger>
);`,
};

export default doc;
