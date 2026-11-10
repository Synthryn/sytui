import { createElement } from "react";
import type { ComponentDoc } from "../shared/doc.ts";
import { Button } from "../button/button.ts";
import { Popover } from "../popover/popover.ts";
import { Menu } from "./menu.ts";
import { MenuItem } from "./menu-item.ts";
import { MenuTrigger } from "./menu-trigger.ts";

// #region demo
const Demo = () =>
  createElement(
    MenuTrigger,
    { defaultOpen: true },
    createElement(Button, null, "Actions"),
    createElement(
      Popover,
      null,
      createElement(
        Menu,
        { "aria-label": "Actions" },
        createElement(MenuItem, { id: "rename" }, "Rename"),
        createElement(MenuItem, { id: "delete" }, "Delete"),
      ),
    ),
  );
// #endregion

export default {
  name: "MenuTrigger",
  slug: "menu-trigger",
  group: "Actions",
  description:
    "Connects a Button to the Popover and Menu beside it. A press, Enter, ArrowDown or ArrowUp opens the menu and focus returns to the button when it closes.",
  Demo,
  props: [
    { name: "isOpen", type: "boolean", description: "Whether the menu is open (controlled)." },
    {
      name: "defaultOpen",
      type: "boolean",
      description: "Whether the menu starts open (uncontrolled).",
    },
    {
      name: "onOpenChange",
      type: "(isOpen: boolean) => void",
      description: "Called when the menu opens or closes.",
    },
    {
      name: "children",
      type: "ReactNode",
      description: "A Button, then the Popover with the Menu.",
    },
  ],
  renderProps: [],
  dataAttributes: [],
  keys: [
    { key: "Enter / Space", action: "On the button, opens the menu at its first item." },
    {
      key: "ArrowDown / ArrowUp",
      action: "On the button, opens the menu at its first or last item.",
    },
    { key: "Escape", action: "Closes the menu and focuses the button." },
  ],
  a11y: {
    role: "button",
    name: "the button's text; the menu is named by the button",
    states: ["expanded"],
    notes: ['The button publishes aria-expanded and aria-haspopup="menu".'],
  },
  source: `const Demo = () =>
  createElement(
    MenuTrigger,
    { defaultOpen: true },
    createElement(Button, null, "Actions"),
    createElement(
      Popover,
      null,
      createElement(
        Menu,
        { "aria-label": "Actions" },
        createElement(MenuItem, { id: "rename" }, "Rename"),
        createElement(MenuItem, { id: "delete" }, "Delete"),
      ),
    ),
  );`,
} satisfies ComponentDoc;
