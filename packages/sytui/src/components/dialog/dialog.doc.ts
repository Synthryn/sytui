import { createElement } from "react";
import type { ComponentDoc } from "../shared/doc.ts";
import { Button } from "../button/button.ts";
import { Heading } from "../heading/heading.ts";
import { Modal } from "../modal/modal.ts";
import { DialogTrigger } from "../popover/dialog-trigger.ts";
import { Dialog } from "./dialog.ts";

// #region demo
const Demo = () =>
  createElement(
    DialogTrigger,
    { defaultOpen: true },
    createElement(Button, null, "Remove"),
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
  );
// #endregion

export default {
  name: "Dialog",
  slug: "dialog",
  group: "Layout",
  description:
    "The content of a modal or popover: a dialog named by its title heading. A close-slot Button inside closes the overlay.",
  Demo,
  props: [
    { name: "id", type: "string", description: "Element id." },
    {
      name: "role",
      type: '"dialog" | "alertdialog"',
      default: '"dialog"',
      description: "alertdialog is for a dialog that needs an answer; both publish as dialog.",
    },
    {
      name: "aria-label",
      type: "string",
      description: 'Names the dialog; without it a Heading slot="title" names it.',
    },
    { name: "aria-labelledby", type: "string", description: "Id of the naming element." },
    { name: "aria-describedby", type: "string", description: "Id of the describing element." },
    {
      name: "className",
      type: "string | function",
      description: "Classes; a string replaces the defaults.",
    },
    { name: "style", type: "CSSProperties | function", description: "Inline style." },
    {
      name: "children",
      type: "ReactNode | function",
      description: "Content, or a function of { close }.",
    },
    { name: "slot", type: "string | null", description: "Slot name for DialogContext." },
  ],
  renderProps: [
    { name: "close", type: "() => void", description: "Closes the overlay the dialog is in." },
  ],
  dataAttributes: [],
  keys: [{ key: "Escape", action: "Closes the overlay the dialog is in." }],
  a11y: {
    role: "dialog",
    name: 'aria-label, else the Heading slot="title"',
    states: [],
    notes: [
      "A dialog with nothing to tab to takes focus itself.",
      "The contract has no alertdialog, so role alertdialog publishes as dialog.",
      'Button slot="close" closes the overlay.',
    ],
  },
  source: `const Demo = () =>
  createElement(
    DialogTrigger,
    { defaultOpen: true },
    createElement(Button, null, "Remove"),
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
  );`,
} satisfies ComponentDoc;
