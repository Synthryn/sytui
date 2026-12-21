import type { ComponentDoc } from "../shared/doc.ts";
import { Button, Menu, MenuItem, MenuTrigger, Popover, SubmenuTrigger } from "@synthryn/sytui";

// #region demo
const Demo = () => (
  <MenuTrigger>
    <Button>File</Button>
    <Popover>
      <Menu aria-label="File">
        <MenuItem id="open">Open</MenuItem>
        <SubmenuTrigger>
          <MenuItem id="export">Export</MenuItem>
          <Popover>
            <Menu aria-label="Export">
              <MenuItem id="pdf">PDF</MenuItem>
              <MenuItem id="png">PNG</MenuItem>
            </Menu>
          </Popover>
        </SubmenuTrigger>
      </Menu>
    </Popover>
  </MenuTrigger>
);
// #endregion

const doc: ComponentDoc = {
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
  source: `const Demo = () => (
  <MenuTrigger>
    <Button>File</Button>
    <Popover>
      <Menu aria-label="File">
        <MenuItem id="open">Open</MenuItem>
        <SubmenuTrigger>
          <MenuItem id="export">Export</MenuItem>
          <Popover>
            <Menu aria-label="Export">
              <MenuItem id="pdf">PDF</MenuItem>
              <MenuItem id="png">PNG</MenuItem>
            </Menu>
          </Popover>
        </SubmenuTrigger>
      </Menu>
    </Popover>
  </MenuTrigger>
);`,
};

export default doc;
