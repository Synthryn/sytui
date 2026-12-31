import type { ComponentDoc } from "../shared/doc.ts";
import { Button, OverlayArrow, Tooltip, TooltipTrigger } from "@synthryn/sytui";

// #region demo
const Demo = () => (
  <TooltipTrigger>
    <Button>Save</Button>
    <Tooltip className="border">
      <OverlayArrow />
      Writes the file
    </Tooltip>
  </TooltipTrigger>
);
// #endregion

const doc: ComponentDoc = {
  name: "Tooltip",
  slug: "tooltip",
  group: "Layout",
  description:
    "A short description anchored to its trigger, shown on hover or keyboard focus. It never takes pointer input.",
  Demo,
  props: [
    { name: "id", type: "string", description: "Element id." },
    {
      name: "triggerRef",
      type: "RefObject<DirectHandle | null>",
      description: "The anchor; it needs an id. A TooltipTrigger provides it.",
    },
    {
      name: "placement",
      type: "string",
      default: '"top"',
      description: "Side of the trigger, as for Popover.",
    },
    { name: "offset", type: "number", description: "Cells between trigger and tooltip." },
    { name: "crossOffset", type: "number", description: "Cells along the trigger's edge." },
    {
      name: "shouldFlip",
      type: "boolean",
      default: "true",
      description: "Use the opposite side when it does not fit.",
    },
    {
      name: "containerPadding",
      type: "number",
      description: "Cells kept free at each viewport edge.",
    },
    { name: "isOpen", type: "boolean", description: "Controlled open state." },
    { name: "defaultOpen", type: "boolean", description: "Initial open state." },
    {
      name: "onOpenChange",
      type: "(isOpen: boolean) => void",
      description: "Called when it asks to open or close.",
    },
    {
      name: "exitDuration",
      type: "number",
      description:
        "Milliseconds it stays after closing, with isExiting true, so an exit animation can play. Default 0.",
    },
    {
      name: "className",
      type: "string | function",
      description: "Classes added to the defaults; a function replaces them.",
    },
    { name: "style", type: "CSSProperties | function", description: "Inline style." },
    { name: "children", type: "ReactNode | function", description: "The text." },
    { name: "slot", type: "string | null", description: "Slot name for TooltipContext." },
  ],
  renderProps: [
    { name: "placement", type: "string", description: "The side of the trigger, after flipping." },
    {
      name: "isEntering",
      type: "boolean",
      description: "Reserved for enter animations; always false.",
    },
    {
      name: "isExiting",
      type: "boolean",
      description: "Reserved for exit animations; always false.",
    },
  ],
  dataAttributes: [{ name: "data-placement", description: "The side of the trigger." }],
  keys: [{ key: "Escape", action: "Hides the tooltip while its trigger is focused." }],
  a11y: {
    role: "tooltip",
    name: "its text",
    states: [],
    notes: [
      "The trigger references the open tooltip through aria-describedby.",
      "pointerEvents is none: a tooltip never takes a press or hover.",
    ],
  },
  source: `const Demo = () => (
  <TooltipTrigger>
    <Button>Save</Button>
    <Tooltip className="border">
      <OverlayArrow />
      Writes the file
    </Tooltip>
  </TooltipTrigger>
);`,
};

export default doc;
