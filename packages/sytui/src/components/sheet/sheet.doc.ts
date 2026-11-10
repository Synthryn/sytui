import { createElement } from "react";
import type { ComponentDoc } from "../shared/doc.ts";
import { Button } from "../button/button.ts";
import { Dialog } from "../dialog/dialog.ts";
import { Heading } from "../heading/heading.ts";
import { DialogTrigger } from "../popover/dialog-trigger.ts";
import { Sheet } from "./sheet.ts";

// #region demo
const Demo = () =>
  createElement(
    DialogTrigger,
    { defaultOpen: true },
    createElement(Button, null, "Settings"),
    createElement(
      Sheet,
      { side: "right", isDismissable: true },
      createElement(
        Dialog,
        null,
        createElement(Heading, { slot: "title" }, "Delete file"),
        createElement("text", null, "This cannot be undone."),
        createElement(Button, { slot: "close" }, "Cancel"),
      ),
    ),
  );
// #endregion

export default {
  name: "Sheet",
  slug: "sheet",
  group: "Layout",
  description:
    "A modal panel docked to one edge of the viewport. It opens from a DialogTrigger and closes on Escape or a press beside it.",
  Demo,
  props: [
    {
      name: "side",
      type: '"left" | "right" | "top" | "bottom"',
      default: '"right"',
      description: "The edge the panel is docked to.",
    },
    {
      name: "className",
      type: "string | function",
      description: "Classes of the panel; the edge-spanning size stays.",
    },
    { name: "style", type: "CSSProperties | function", description: "Inline style of the panel." },
    { name: "children", type: "ReactNode | function", description: "The dialog." },
    { name: "id", type: "string", description: "Element id." },
    { name: "isOpen", type: "boolean", description: "Controlled open state." },
    { name: "defaultOpen", type: "boolean", description: "Initial open state." },
    {
      name: "onOpenChange",
      type: "(isOpen: boolean) => void",
      description: "Called when it asks to open or close.",
    },
    {
      name: "isDismissable",
      type: "boolean",
      default: "false",
      description: "A press beside the panel closes it.",
    },
    {
      name: "isKeyboardDismissDisabled",
      type: "boolean",
      default: "false",
      description: "Escape no longer closes it.",
    },
    { name: "invokerId", type: "string", description: "The id of the element that opened it." },
  ],
  renderProps: [
    { name: "side", type: "string", description: "The docked edge." },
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
  dataAttributes: [{ name: "data-side", description: "The docked edge." }],
  keys: [
    { key: "Escape", action: "Closes the topmost modal." },
    { key: "Tab / Shift+Tab", action: "Moves focus inside the modal; the page below is inert." },
  ],
  a11y: {
    role: "none",
    name: "the Dialog inside",
    states: [],
    notes: [
      "A Sheet is a modal: the page below is inert.",
      "The default panel is half the viewport deep; slide animation arrives with the motion work.",
    ],
  },
  source: `const Demo = () =>
  createElement(
    DialogTrigger,
    { defaultOpen: true },
    createElement(Button, null, "Settings"),
    createElement(
      Sheet,
      { side: "right", isDismissable: true },
      createElement(
        Dialog,
        null,
        createElement(Heading, { slot: "title" }, "Delete file"),
        createElement("text", null, "This cannot be undone."),
        createElement(Button, { slot: "close" }, "Cancel"),
      ),
    ),
  );`,
} satisfies ComponentDoc;
