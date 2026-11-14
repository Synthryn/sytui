import { createElement } from "react";
import type { ComponentDoc } from "../shared/doc.ts";
import { Button } from "../button/button.ts";
import { Dialog } from "../dialog/dialog.ts";
import { Heading } from "../heading/heading.ts";
import { DialogTrigger } from "../popover/dialog-trigger.ts";
import { Modal } from "./modal.ts";
import { ModalOverlay } from "./modal-overlay.ts";

// #region demo
const Demo = () =>
  createElement(
    DialogTrigger,
    null,
    createElement(Button, null, "Remove"),
    createElement(
      ModalOverlay,
      { isDismissable: true },
      createElement(
        Modal,
        null,
        createElement(
          Dialog,
          null,
          createElement(Heading, { slot: "title" }, "Delete file"),
          createElement("text", null, "This cannot be undone."),
          createElement(Button, { slot: "close" }, "Cancel"),
        ),
      ),
    ),
  );
// #endregion

export default {
  name: "ModalOverlay",
  slug: "modal-overlay",
  group: "Layout",
  description:
    "The full-viewport layer of a modal: a backdrop and focus scope around a Modal. It sits above an inert page and returns focus to the invoker on close.",
  Demo,
  props: [
    {
      name: "className",
      type: "string | function",
      description:
        "Classes of the overlay root; a string replaces the default, which centres the Modal and sizes the root to the viewport.",
    },
    { name: "style", type: "CSSProperties | function", description: "Inline style of the root." },
    { name: "children", type: "ReactNode | function", description: "A Modal." },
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
      description: "A press on the backdrop closes it. Escape closes it either way.",
    },
    {
      name: "isKeyboardDismissDisabled",
      type: "boolean",
      default: "false",
      description: "Escape no longer closes it.",
    },
    {
      name: "invokerId",
      type: "string",
      description:
        "The id of the element that opened it: focus returns there. A DialogTrigger provides it.",
    },
    { name: "slot", type: "string | null", description: "Slot name for ModalContext." },
  ],
  renderProps: [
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
  dataAttributes: [],
  keys: [
    { key: "Escape", action: "Closes the topmost modal." },
    { key: "Tab / Shift+Tab", action: "Moves focus inside the modal; the page below is inert." },
  ],
  a11y: {
    role: "none",
    name: "the Dialog inside",
    states: [],
    notes: [
      "The default class name centres the Modal on both axes of the viewport with items-center and justify-center.",
      "Presses on the page below are dropped; a press anywhere outside the Modal closes it with isDismissable.",
    ],
  },
  source: `const Demo = () =>
  createElement(
    DialogTrigger,
    null,
    createElement(Button, null, "Remove"),
    createElement(
      ModalOverlay,
      { isDismissable: true },
      createElement(
        Modal,
        null,
        createElement(
          Dialog,
          null,
          createElement(Heading, { slot: "title" }, "Delete file"),
          createElement("text", null, "This cannot be undone."),
          createElement(Button, { slot: "close" }, "Cancel"),
        ),
      ),
    ),
  );`,
} satisfies ComponentDoc;
