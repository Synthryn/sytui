import { createElement } from "react";
import type { ComponentDoc } from "../shared/doc.ts";
import { Button } from "../button/button.ts";
import { Popover } from "../popover/popover.ts";
import { Menu } from "./menu.ts";
import { MenuItem } from "./menu-item.ts";
import { MenuTrigger } from "./menu-trigger.ts";
import { SubmenuTrigger } from "./submenu-trigger.ts";

// #region demo
const Demo = () =>
  createElement(
    MenuTrigger,
    { defaultOpen: true },
    createElement(Button, null, "File"),
    createElement(
      Popover,
      null,
      createElement(
        Menu,
        { "aria-label": "File" },
        createElement(MenuItem, { id: "open" }, "Open"),
        createElement(
          SubmenuTrigger,
          null,
          createElement(MenuItem, { id: "export" }, "Export"),
          createElement(
            Popover,
            null,
            createElement(
              Menu,
              { "aria-label": "Export" },
              createElement(MenuItem, { id: "pdf" }, "PDF"),
              createElement(MenuItem, { id: "png" }, "PNG"),
            ),
          ),
        ),
      ),
    ),
  );
// #endregion

export default {
  name: "SubmenuTrigger",
  slug: "submenu-trigger",
  group: "Actions",
  description:
    "An item of a Menu that opens a submenu: a MenuItem, then the Popover holding the submenu's Menu. It must be inside a MenuTrigger.",
  Demo,
  props: [
    {
      name: "children",
      type: "ReactNode",
      description: "A MenuItem, then the Popover with the submenu's Menu.",
    },
  ],
  renderProps: [],
  dataAttributes: [],
  keys: [
    {
      key: "ArrowRight",
      action: "Opens the submenu at its first item (ArrowLeft in right-to-left locales).",
    },
    { key: "Enter / Space", action: "Opens the submenu at its first item." },
    {
      key: "ArrowLeft",
      action:
        "In the submenu, closes it and focuses its item (ArrowRight in right-to-left locales).",
    },
    { key: "Escape", action: "Closes only the submenu." },
  ],
  a11y: {
    role: "menuitem",
    name: "the MenuItem's text",
    states: ["expanded"],
    notes: [
      'The item publishes aria-expanded and aria-haspopup="menu"; the submenu is named by the item.',
      "A press outside any menu closes every level.",
    ],
  },
  source: `const Demo = () =>
  createElement(
    MenuTrigger,
    { defaultOpen: true },
    createElement(Button, null, "File"),
    createElement(
      Popover,
      null,
      createElement(
        Menu,
        { "aria-label": "File" },
        createElement(MenuItem, { id: "open" }, "Open"),
        createElement(
          SubmenuTrigger,
          null,
          createElement(MenuItem, { id: "export" }, "Export"),
          createElement(
            Popover,
            null,
            createElement(
              Menu,
              { "aria-label": "Export" },
              createElement(MenuItem, { id: "pdf" }, "PDF"),
              createElement(MenuItem, { id: "png" }, "PNG"),
            ),
          ),
        ),
      ),
    ),
  );`,
} satisfies ComponentDoc;
