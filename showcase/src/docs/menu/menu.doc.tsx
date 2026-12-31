import type { ComponentDoc } from "../shared/doc.ts";
import { Button, ContextMenuTrigger, Menu, MenuItem, MenuTrigger, Popover } from "@synthryn/sytui";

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

// #region variant: Context menu
const ContextMenu = () => (
  <ContextMenuTrigger>
    <Button>notes.txt</Button>
    <Popover>
      <Menu aria-label="File">
        <MenuItem id="rename">Rename</MenuItem>
        <MenuItem id="delete">Delete</MenuItem>
      </Menu>
    </Popover>
  </ContextMenuTrigger>
);
// #endregion

const doc: ComponentDoc = {
  name: "Menu",
  stage: "center",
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
    {
      title: "Context menu",
      Demo: ContextMenu,
      source: `const ContextMenu = () => (
  <ContextMenuTrigger>
    <Button>notes.txt</Button>
    <Popover>
      <Menu aria-label="File">
        <MenuItem id="rename">Rename</MenuItem>
        <MenuItem id="delete">Delete</MenuItem>
      </Menu>
    </Popover>
  </ContextMenuTrigger>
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
      description: "Called with the key of a chosen item that has an action.",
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
      name: "escapeKeyBehavior",
      type: '"clearSelection" | "none"',
      description: "What Escape does with a selection. Default clearSelection.",
    },
    {
      name: "disallowTypeAhead",
      type: "boolean",
      description: "Typing does not move focus to a matching item.",
    },
    {
      name: "disallowSelectAll",
      type: "boolean",
      description: "Ctrl+A does not select every item.",
    },
    {
      name: "selectionBehavior",
      type: '"toggle" | "replace"',
      description:
        "toggle (default) toggles an item on a press; replace selects only the pressed item and a modifier extends.",
    },
    {
      name: "disabledBehavior",
      type: '"all" | "selection"',
      description:
        "all (default) also takes disabled items out of keyboard navigation; selection only blocks selecting them.",
    },
    {
      name: "disallowEmptySelection",
      type: "boolean",
      description: "The last selected item cannot be deselected.",
    },
    {
      name: "className",
      type: "string | (values) => string",
      description: "A string adds to the default utilities; a function replaces them.",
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
      key: "Tab / Shift+Tab",
      action: "Closes every menu and moves on from the trigger, as the ARIA menu pattern does.",
    },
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
};

export default doc;
