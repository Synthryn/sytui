import { createElement } from "react";
import type { ComponentDoc } from "../shared/doc.ts";
import { Button } from "../button/button.ts";
import { Tooltip } from "./tooltip.ts";
import { TooltipTrigger } from "./tooltip-trigger.ts";

// #region demo
const Demo = () =>
  createElement(
    TooltipTrigger,
    { defaultOpen: true },
    createElement(Button, null, "Save"),
    createElement(Tooltip, { defaultOpen: true }, "Writes the file"),
  );
// #endregion

export default {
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
      name: "className",
      type: "string | function",
      description: "Classes; a string replaces the defaults.",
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
  source: `const Demo = () =>
  createElement(
    TooltipTrigger,
    { defaultOpen: true },
    createElement(Button, null, "Save"),
    createElement(Tooltip, { defaultOpen: true }, "Writes the file"),
  );`,
} satisfies ComponentDoc;
