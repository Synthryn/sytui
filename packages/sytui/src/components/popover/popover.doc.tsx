import type { ComponentDoc } from "../shared/doc.ts";
import { Button } from "../button/button.ts";
import { DialogTrigger } from "./dialog-trigger.ts";
import { OverlayArrow, Popover } from "./popover.ts";

// #region demo
const Demo = () => (
  <DialogTrigger>
    <Button>Details</Button>
    <Popover placement="bottom start">
      <OverlayArrow />
      <text className="px-1">Opens beside its trigger</text>
    </Popover>
  </DialogTrigger>
);
// #endregion

// #region variant: Beside the trigger
const Beside = () => (
  <DialogTrigger>
    <Button variant="secondary">Open to the side</Button>
    <Popover placement="end" offset={1} trigger="Open to the side">
      <text className="px-1">Placed to the right of the button</text>
    </Popover>
  </DialogTrigger>
);
// #endregion

export default {
  name: "Popover",
  slug: "popover",
  group: "Layout",
  description:
    "An overlay anchored to a trigger that flips at the viewport edge and dismisses on Escape or a press outside. Focus moves into it, stays inside, and returns to the trigger on close.",
  Demo,
  variants: [
    {
      title: "Beside the trigger",
      Demo: Beside,
      source: `const Beside = () => (
  <DialogTrigger>
    <Button variant="secondary">Open to the side</Button>
    <Popover placement="end" offset={1} trigger="Open to the side">
      <text className="px-1">Placed to the right of the button</text>
    </Popover>
  </DialogTrigger>
);`,
    },
  ],
  props: [
    { name: "id", type: "string", description: "Element id." },
    {
      name: "triggerRef",
      type: "RefObject<DirectHandle | null>",
      description:
        "The element the popover is anchored to; it needs an id. A DialogTrigger provides it.",
    },
    {
      name: "trigger",
      type: "string",
      description: "Names the kind of trigger in data-trigger.",
    },
    {
      name: "placement",
      type: "string",
      default: '"bottom"',
      description:
        'top, bottom, left, right, start or end, optionally followed by " start" or " end". start and end follow the locale direction.',
    },
    {
      name: "offset",
      type: "number",
      default: "0",
      description: "Cells between trigger and popover.",
    },
    {
      name: "crossOffset",
      type: "number",
      default: "0",
      description: "Cells the popover moves along the trigger's edge.",
    },
    {
      name: "shouldFlip",
      type: "boolean",
      default: "true",
      description: "Use the opposite side when the preferred one does not fit.",
    },
    {
      name: "containerPadding",
      type: "number",
      default: "0",
      description: "Cells kept free at each viewport edge.",
    },
    { name: "isOpen", type: "boolean", description: "Controlled open state." },
    { name: "defaultOpen", type: "boolean", description: "Initial open state." },
    {
      name: "onOpenChange",
      type: "(isOpen: boolean) => void",
      description: "Called when the popover asks to open or close.",
    },
    {
      name: "isNonModal",
      type: "boolean",
      default: "false",
      description:
        "Keeps focus where it is and lets presses outside through; only Escape from inside closes it.",
    },
    {
      name: "isKeyboardDismissDisabled",
      type: "boolean",
      default: "false",
      description: "Escape no longer closes the popover.",
    },
    { name: "aria-label", type: "string", description: "The popover's name." },
    { name: "aria-labelledby", type: "string", description: "Id of the element that names it." },
    { name: "slot", type: "string | null", description: "Slot name in PopoverContext." },
    { name: "ref", type: "Ref<DirectHandle>", description: "The popover's overlay element." },
  ],
  renderProps: [
    {
      name: "placement",
      type: '"top" | "bottom" | "left" | "right"',
      description: "The side of the trigger the popover is on, after flipping.",
    },
    { name: "isEntering", type: "boolean", description: "Always false: reserved for animation." },
    { name: "isExiting", type: "boolean", description: "Always false: reserved for animation." },
  ],
  dataAttributes: [
    {
      name: "data-placement",
      description: "The side of the trigger the popover is on: top, bottom, left or right.",
    },
    { name: "data-trigger", description: "The trigger kind, as set by the trigger prop." },
  ],
  keys: [
    {
      key: "Escape",
      action: "Closes the popover; with nested popovers only the innermost closes.",
    },
    { key: "Tab / Shift+Tab", action: "Moves focus inside the popover, wrapping at both ends." },
    {
      key: "Click outside",
      action: "Closes the popover; the press does not reach what is underneath.",
    },
  ],
  a11y: {
    role: "group",
    name: "aria-label",
    states: [],
    notes: [
      "A press on the trigger while the popover is open closes it and does not reopen it.",
      "The trigger does not publish aria-expanded; the popover is a group, not a dialog.",
      "OverlayArrow assumes the one-cell border of the default class and draws on it.",
    ],
  },
  source: `const Demo = () => (
  <DialogTrigger>
    <Button>Details</Button>
    <Popover placement="bottom start">
      <OverlayArrow />
      <text className="px-1">Opens beside its trigger</text>
    </Popover>
  </DialogTrigger>
);`,
} satisfies ComponentDoc;
