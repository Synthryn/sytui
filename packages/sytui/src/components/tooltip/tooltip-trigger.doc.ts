import { createElement } from "react";
import type { ComponentDoc } from "../shared/doc.ts";
import { Button } from "../button/button.ts";
import { Tooltip } from "./tooltip.ts";
import { TooltipTrigger } from "./tooltip-trigger.ts";

// #region demo
const Demo = () =>
  createElement(
    TooltipTrigger,
    { delay: 300, defaultOpen: true },
    createElement(Button, null, "Save"),
    createElement(Tooltip, null, "Writes the file"),
  );
// #endregion

export default {
  name: "TooltipTrigger",
  slug: "tooltip-trigger",
  group: "Layout",
  description:
    "Connects a Button, ToggleButton or Link to the Tooltip beside it. Hover shows it after a delay, keyboard focus at once.",
  Demo,
  props: [
    {
      name: "delay",
      type: "number",
      default: "500",
      description: "Milliseconds of hover before it shows. Focus shows it at once.",
    },
    {
      name: "closeDelay",
      type: "number",
      default: "0",
      description: "Milliseconds before it hides after the pointer leaves.",
    },
    {
      name: "trigger",
      type: '"hover" | "focus"',
      default: '"hover"',
      description: "focus ignores hover.",
    },
    { name: "isDisabled", type: "boolean", default: "false", description: "Never shows." },
    {
      name: "shouldCloseOnPress",
      type: "boolean",
      default: "true",
      description: "Hide when the trigger is pressed.",
    },
    { name: "isOpen", type: "boolean", description: "Controlled open state." },
    { name: "defaultOpen", type: "boolean", description: "Initial open state." },
    {
      name: "onOpenChange",
      type: "(isOpen: boolean) => void",
      description: "Called when it asks to open or close.",
    },
    { name: "children", type: "ReactNode", description: "A trigger, then the Tooltip." },
  ],
  renderProps: [],
  dataAttributes: [],
  keys: [{ key: "Escape", action: "Hides the tooltip." }],
  a11y: {
    role: "tooltip",
    name: "the tooltip's text",
    states: [],
    notes: ["After one tooltip shows, the next shows at once until a short cooldown ends."],
  },
  source: `const Demo = () =>
  createElement(
    TooltipTrigger,
    { delay: 300, defaultOpen: true },
    createElement(Button, null, "Save"),
    createElement(Tooltip, null, "Writes the file"),
  );`,
} satisfies ComponentDoc;
