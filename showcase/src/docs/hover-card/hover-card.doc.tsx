import type { ComponentDoc } from "../shared/doc.ts";
import { HoverCard, HoverCardTrigger, Link, Text } from "@synthryn/sytui";

// #region demo
const Demo = () => (
  <HoverCardTrigger defaultOpen>
    <Link>@ada</Link>
    <HoverCard aria-label="Ada Lovelace" placement="bottom start">
      <Text>Ada Lovelace wrote the first published program.</Text>
    </HoverCard>
  </HoverCardTrigger>
);
// #endregion

const doc: ComponentDoc = {
  name: "HoverCard",
  slug: "hover-card",
  group: "Layout",
  description: "The card of a HoverCardTrigger, a non-modal popover beside the trigger.",
  Demo,
  props: [
    { name: "placement", type: "string", default: '"bottom"', description: "See Popover." },
    { name: "offset", type: "number", description: "Cells between trigger and card." },
    { name: "crossOffset", type: "number", description: "Shift along the trigger." },
    {
      name: "shouldFlip",
      type: "boolean",
      default: "true",
      description: "Use the opposite side when the preferred one overflows.",
    },
    { name: "containerPadding", type: "number", description: "Space kept at the screen edge." },
    {
      name: "exitDuration",
      type: "number",
      default: "0",
      description: "Milliseconds the card stays, isExiting, after it closes.",
    },
    {
      name: "className",
      type: "string | (values) => string",
      description: "A string adds to the default utilities, a function replaces them.",
    },
    {
      name: "style",
      type: "CSSProperties | (values) => CSSProperties",
      description: "Inline declarations.",
    },
    { name: "children", type: "ReactNode | (values) => ReactNode", description: "The content." },
    { name: "aria-label", type: "string", description: "Names the card." },
    { name: "aria-labelledby", type: "string", description: "Id of the element naming the card." },
    { name: "ref", type: "Ref<DirectHandle>", description: "The card's host element." },
  ],
  renderProps: [
    { name: "placement", type: "PlacementSide", description: "The side it is on, after flipping." },
    { name: "isEntering", type: "boolean", description: "True on the first render." },
    { name: "isExiting", type: "boolean", description: "Closed and still shown." },
  ],
  dataAttributes: [],
  keys: [{ key: "Escape", action: "Closes the card." }],
  a11y: { role: "group", name: "aria-label or aria-labelledby", states: [], notes: [] },
  source: `const Demo = () => (
  <HoverCardTrigger defaultOpen>
    <Link>@ada</Link>
    <HoverCard aria-label="Ada Lovelace" placement="bottom start">
      <Text>Ada Lovelace wrote the first published program.</Text>
    </HoverCard>
  </HoverCardTrigger>
);`,
};

export default doc;
