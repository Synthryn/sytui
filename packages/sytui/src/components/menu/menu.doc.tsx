import type { ComponentDoc } from "../shared/doc.ts";
import { Button } from "../button/button.ts";
import { Popover } from "../popover/popover.ts";
import { Menu } from "./menu.ts";
import { MenuItem } from "./menu-item.ts";
import { MenuTrigger } from "./menu-trigger.ts";

// #region demo
const Demo = () => (
  <MenuTrigger>
    <Button>Edit</Button>
    <Popover>
      <Menu aria-label="Edit">
        <MenuItem id="cut">Cut</MenuItem>
        <MenuItem id="copy">Copy</MenuItem>
        <MenuItem id="paste" isDisabled>
          Paste
        </MenuItem>
      </Menu>
    </Popover>
  </MenuTrigger>
);
// #endregion

// #region variant: Selection
const Selection = () => (
  <Menu aria-label="Edit" selectionMode="single" defaultSelectedKeys={["copy"]}>
    <MenuItem id="cut">Cut</MenuItem>
    <MenuItem id="copy">Copy</MenuItem>
    <MenuItem id="paste" isDisabled>
      Paste
    </MenuItem>
  </Menu>
);
// #endregion

// #region variant: Empty
const Empty = () => (
  <Menu aria-label="Results" renderEmptyState={() => "Nothing to do"}>
    {[]}
  </Menu>
);
// #endregion

export default {
  name: "Menu",
  slug: "menu",
  group: "Actions",
  description:
    "A list of commands that runs an item's action or selects it, then closes. Put it in a Popover under a MenuTrigger; it is one Tab stop and the arrow keys and typing move focus.",
  Demo,
  variants: [
    {
      title: "Selection",
      Demo: Selection,
      source: `const Selection = () => (
  <Menu aria-label="Edit" selectionMode="single" defaultSelectedKeys={["copy"]}>
    <MenuItem id="cut">Cut</MenuItem>
    <MenuItem id="copy">Copy</MenuItem>
    <MenuItem id="paste" isDisabled>
      Paste
    </MenuItem>
  </Menu>
);`,
    },
    {
      title: "Empty",
      Demo: Empty,
      source: `const Empty = () => (
  <Menu aria-label="Results" renderEmptyState={() => "Nothing to do"}>
    {[]}
  </Menu>
);`,
    },
  ],
  props: [
    { name: "id", type: "string", description: "Element id." },
    {
      name: "items",
      type: "Iterable<T>",
      description: "The objects `children` renders as items, when `children` is a function.",
    },
    {
      name: "dependencies",
      type: "readonly unknown[]",
      description: "Values the item function reads besides the item; a change rebuilds every item.",
    },
    {
      name: "onAction",
      type: "(key: Key) => void",
      description:
        "Called with the key of an item that is pressed (or Enter, Space) and has an action.",
    },
    {
      name: "onClose",
      type: "() => void",
      description: "Called after an item is chosen; a MenuTrigger supplies it to close the menu.",
    },
    {
      name: "selectionMode",
      type: '"none" | "single" | "multiple"',
      default: '"none"',
      description: "How many items can be selected. A multiple menu stays open after a choice.",
    },
    {
      name: "selectedKeys",
      type: '"all" | Iterable<Key>',
      description: "The selected keys (controlled).",
    },
    {
      name: "defaultSelectedKeys",
      type: '"all" | Iterable<Key>',
      description: "The initially selected keys (uncontrolled).",
    },
    {
      name: "onSelectionChange",
      type: "(keys: Selection) => void",
      description: 'Called with the new set of keys, or "all".',
    },
    {
      name: "disabledKeys",
      type: "Iterable<Key>",
      description: "Items that cannot be focused, selected or run.",
    },
    {
      name: "autoFocus",
      type: 'boolean | "first" | "last"',
      description: "Focus an item when the menu mounts; a MenuTrigger sets it.",
    },
    {
      name: "shouldFocusWrap",
      type: "boolean",
      default: "true",
      description: "Moving past the last item continues at the first, and the reverse.",
    },
    {
      name: "renderEmptyState",
      type: "(values) => ReactNode",
      description: "What to show while there are no items.",
    },
    {
      name: "className",
      type: "string | (values) => string",
      description: "Replaces the default utilities.",
    },
    {
      name: "style",
      type: "CSSProperties | (values) => CSSProperties",
      description: "Inline declarations.",
    },
    {
      name: "children",
      type: "ReactNode | (item: T) => ReactNode",
      description: "MenuItems, MenuSections and SubmenuTriggers; or a function of each of `items`.",
    },
  ],
  renderProps: [
    { name: "isEmpty", type: "boolean", description: "The menu has no items." },
    { name: "isFocused", type: "boolean", description: "Focus is on one of the items." },
    { name: "isFocusWithin", type: "boolean", description: "Focus is inside the menu." },
  ],
  dataAttributes: [
    { name: "data-empty", description: "The menu has no items." },
    { name: "data-focused", description: "Focus is on one of the items." },
    { name: "data-focus-within", description: "Focus is inside the menu." },
  ],
  keys: [
    { key: "ArrowDown / ArrowUp", action: "Moves focus to the next or previous item, wrapping." },
    { key: "Home / End", action: "Moves focus to the first or last item." },
    { key: "Enter / Space", action: "Runs the item's action or selects it, then closes the menu." },
    {
      key: "A letter",
      action: "Moves focus to the next item whose text starts with what was typed.",
    },
    {
      key: "ArrowRight / ArrowLeft",
      action:
        "Opens a submenu from its item; closes the submenu (mirrored in right-to-left locales).",
    },
    {
      key: "Escape",
      action: "Closes the innermost menu and returns focus to its trigger or item.",
    },
  ],
  a11y: {
    role: "menu",
    name: "aria-label, or the trigger that opened it",
    states: [],
    notes: [
      "Items are menuitems with disabled and expanded (submenu items); in a menu with selectionMode single they are menuitemradio, in multiple menuitemcheckbox, both with checked.",
    ],
  },
  source: `const Demo = () => (
  <MenuTrigger>
    <Button>Edit</Button>
    <Popover>
      <Menu aria-label="Edit">
        <MenuItem id="cut">Cut</MenuItem>
        <MenuItem id="copy">Copy</MenuItem>
        <MenuItem id="paste" isDisabled>
          Paste
        </MenuItem>
      </Menu>
    </Popover>
  </MenuTrigger>
);`,
} satisfies ComponentDoc;
