import type { ComponentDoc } from "../shared/doc.ts";
import { Button, DialogTrigger, OverlayArrow, Popover } from "@synthryn/sytui";

// #region demo
const Demo = () => (
  <DialogTrigger>
    <Button>Details</Button>
    <Popover placement="bottom start">
      <OverlayArrow />
      <span className="p-[16px]">Opens beside its trigger</span>
    </Popover>
  </DialogTrigger>
);
// #endregion

// #region variant: Beside the trigger
const Beside = () => (
  <DialogTrigger>
    <Button variant="secondary">Open to the side</Button>
    <Popover placement="end" trigger="Open to the side">
      <span className="p-[16px]">Placed to the right of the button</span>
    </Popover>
  </DialogTrigger>
);
// #endregion

const doc: ComponentDoc = {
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
    <Popover placement="end" trigger="Open to the side">
      <span className="p-[16px]">Placed to the right of the button</span>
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
      default: "1",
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
      description: "Leaves focus and outside presses alone; only Escape from inside closes it.",
    },
    {
      name: "isKeyboardDismissDisabled",
      type: "boolean",
      default: "false",
      description: "Escape no longer closes the popover.",
    },
    {
      name: "onHoverStart",
      type: "(event: StateEvent) => void",
      description: "Called when the pointer enters the popover.",
    },
    {
      name: "onHoverEnd",
      type: "(event: StateEvent) => void",
      description: "Called when the pointer leaves the popover.",
    },
    {
      name: "onFocusWithin",
      type: "(event: StateEvent) => void",
      description: "Called when focus enters the popover.",
    },
    {
      name: "onBlurWithin",
      type: "(event: StateEvent) => void",
      description: "Called when focus leaves the popover.",
    },
    { name: "aria-label", type: "string", description: "The popover's name." },
    { name: "aria-labelledby", type: "string", description: "Id of the element that names it." },
    { name: "slot", type: "string | null", description: "Slot name in PopoverContext." },
    { name: "ref", type: "Ref<DirectHandle>", description: "The popover's overlay element." },
    {
      name: "exitDuration",
      type: "number",
      description:
        "Milliseconds it stays after closing, with isExiting true, so an exit animation can play. Default 0.",
    },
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
      <span className="p-[16px]">Opens beside its trigger</span>
    </Popover>
  </DialogTrigger>
);`,
};

export default doc;
