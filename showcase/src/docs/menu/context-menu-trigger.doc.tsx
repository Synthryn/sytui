import type { ComponentDoc } from "../shared/doc.ts";
import { Button, ContextMenuTrigger, Menu, MenuItem, Popover } from "@synthryn/sytui";

// #region demo
const Demo = () => (
  <ContextMenuTrigger>
    <Button variant="secondary">Right-click me</Button>
    <Popover>
      <Menu aria-label="File">
        <MenuItem id="rename">Rename</MenuItem>
        <MenuItem id="delete">Delete</MenuItem>
      </Menu>
    </Popover>
  </ContextMenuTrigger>
);
// #endregion

// #region variant: Disabled
const Disabled = () => (
  <ContextMenuTrigger isDisabled>
    <Button variant="secondary">No menu here</Button>
    <Popover>
      <Menu aria-label="File">
        <MenuItem id="rename">Rename</MenuItem>
      </Menu>
    </Popover>
  </ContextMenuTrigger>
);
// #endregion

const doc: ComponentDoc = {
  name: "ContextMenuTrigger",
  slug: "context-menu-trigger",
  group: "Navigation",
  description:
    "Opens a Menu for an element on a secondary press, Shift+F10 or the Menu key, where the pointer or the element is.",
  Demo,
  variants: [
    {
      title: "Disabled",
      Demo: Disabled,
      source: `const Disabled = () => (
  <ContextMenuTrigger isDisabled>
    <Button variant="secondary">No menu here</Button>
    <Popover>
      <Menu aria-label="File">
        <MenuItem id="rename">Rename</MenuItem>
      </Menu>
    </Popover>
  </ContextMenuTrigger>
);`,
    },
  ],
  props: [
    { name: "children", type: "ReactNode", description: "The element, then the Popover." },
    { name: "isDisabled", type: "boolean", default: "false", description: "Opens nothing." },
    { name: "isOpen", type: "boolean", description: "Controlled open state." },
    { name: "defaultOpen", type: "boolean", description: "Initial open state." },
    {
      name: "onOpenChange",
      type: "(isOpen: boolean) => void",
      description: "Called when it asks to open or close.",
    },
    { name: "className", type: "string", description: "The box around the element." },
  ],
  renderProps: [],
  dataAttributes: [],
  keys: [
    { key: "Shift+F10 / Menu", action: "Open the menu at the focused element." },
    { key: "Escape", action: "Close it." },
  ],
  a11y: { role: "menu", name: "the Menu's aria-label", states: [], notes: [] },
  source: `const Demo = () => (
  <ContextMenuTrigger>
    <Button variant="secondary">Right-click me</Button>
    <Popover>
      <Menu aria-label="File">
        <MenuItem id="rename">Rename</MenuItem>
        <MenuItem id="delete">Delete</MenuItem>
      </Menu>
    </Popover>
  </ContextMenuTrigger>
);`,
};

export default doc;
