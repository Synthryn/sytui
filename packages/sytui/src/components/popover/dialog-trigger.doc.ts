import { createElement } from "react";
import type { ComponentDoc } from "../shared/doc.ts";
import { Button } from "../button/button.ts";
import { Dialog } from "../dialog/dialog.ts";
import { Heading } from "../heading/heading.ts";
import { Modal } from "../modal/modal.ts";
import { DialogTrigger } from "./dialog-trigger.ts";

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
  name: "DialogTrigger",
  slug: "dialog-trigger",
  group: "Layout",
  description:
    "Connects a trigger Button to the Popover or Modal beside it. It owns the open state and returns focus to the trigger on close.",
  Demo,
  props: [
    { name: "isOpen", type: "boolean", description: "Controlled open state." },
    { name: "defaultOpen", type: "boolean", description: "Initial open state." },
    {
      name: "onOpenChange",
      type: "(isOpen: boolean) => void",
      description: "Called when it asks to open or close.",
    },
    { name: "children", type: "ReactNode", description: "A Button, then a Popover or Modal." },
  ],
  renderProps: [],
  dataAttributes: [],
  keys: [
    { key: "Enter / Space", action: "Toggles the overlay." },
    { key: "Escape", action: "Closes an open popover from the trigger." },
  ],
  a11y: {
    role: "button",
    name: "the trigger's text",
    states: ["expanded"],
    notes: ["The trigger publishes aria-haspopup=dialog and expanded."],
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
