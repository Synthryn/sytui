import type { ComponentDoc } from "../shared/doc.ts";
import { Button, Icon, Menu, MenuItem } from "@synthryn/sytui";

// #region demo
/** The check stands in a column of its own, so every label starts at the same place. */
const checked =
  (label: string) =>
  ({ isSelected }: { isSelected: boolean }) => (
    <>
      <span className="w-[3ch] shrink-0">{isSelected ? <Icon name="check" /> : null}</span>
      {label}
    </>
  );

const Demo = () => (
  <Menu aria-label="File" selectionMode="multiple" defaultSelectedKeys={["bold"]}>
    <MenuItem id="bold" textValue="Bold">
      {checked("Bold")}
    </MenuItem>
    <MenuItem id="italic" textValue="Italic">
      {checked("Italic")}
    </MenuItem>
    <MenuItem id="strike" textValue="Strikethrough" isDisabled>
      {checked("Strikethrough")}
    </MenuItem>
  </Menu>
);
// #endregion

// #region variant: Reached by Tab from another control
const ReachedByTabFromAnotherControl = () => (
  <div className="flex flex-col gap-1">
    <Button>Before</Button>
    <Menu aria-label="Steps">
      <MenuItem id="one">One</MenuItem>
      <MenuItem id="two">Two</MenuItem>
    </Menu>
  </div>
);
// #endregion

const doc: ComponentDoc = {
  name: "MenuItem",
  slug: "menu-item",
  group: "Actions",
  description:
    "One command of a Menu. A press, Enter or Space runs its onAction (and the Menu's), and selects it when the Menu has a selectionMode.",
  Demo,
  variants: [
    {
      title: "Reached by Tab from another control",
      Demo: ReachedByTabFromAnotherControl,
      source: `const ReachedByTabFromAnotherControl = () => (
  <div className="flex flex-col gap-1">
    <Button>Before</Button>
    <Menu aria-label="Steps">
      <MenuItem id="one">One</MenuItem>
      <MenuItem id="two">Two</MenuItem>
    </Menu>
  </div>
);`,
    },
  ],
  props: [
    { name: "id", type: "Key", description: "The item's key; unique in the menu." },
    {
      name: "textValue",
      type: "string",
      description: "The text typeahead matches; defaults to string children, then aria-label.",
    },
    {
      name: "aria-label",
      type: "string",
      description: "The name when the children carry no text.",
    },
    {
      name: "isDisabled",
      type: "boolean",
      default: "false",
      description: "Cannot be focused or run.",
    },
    { name: "onAction", type: "() => void", description: "Runs when the item is chosen." },
    {
      name: "closeOnSelect",
      type: "boolean",
      description:
        "Close the menu after this item. Default: unless the menu selects several items.",
    },
    {
      name: "onHoverStart",
      type: "(event) => void",
      description: "Called when the pointer enters the item.",
    },
    {
      name: "onHoverEnd",
      type: "(event) => void",
      description: "Called when the pointer leaves the item.",
    },
    {
      name: "onHoverChange",
      type: "(isHovering: boolean) => void",
      description: "Called when hovering starts or ends.",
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
      type: "ReactNode | (values) => ReactNode",
      description: "The item's content.",
    },
  ],
  renderProps: [
    { name: "isHovered", type: "boolean", description: "The pointer is over the item." },
    { name: "isPressed", type: "boolean", description: "The item is being pressed." },
    { name: "isSelected", type: "boolean", description: "The item is selected." },
    { name: "isFocused", type: "boolean", description: "The item has focus." },
    { name: "isFocusVisible", type: "boolean", description: "The item has keyboard focus." },
    { name: "isDisabled", type: "boolean", description: "The item is disabled." },
    {
      name: "selectionMode",
      type: '"none" | "single" | "multiple"',
      description: "The menu's selection mode.",
    },
    {
      name: "selectionBehavior",
      type: '"toggle" | "replace"',
      description: "The menu's selection behavior.",
    },
    { name: "allowsSelection", type: "boolean", description: "A press selects the item." },
    { name: "hasAction", type: "boolean", description: "A press runs the item's action." },
    { name: "hasSubmenu", type: "boolean", description: "The item opens a submenu." },
    { name: "isOpen", type: "boolean", description: "Its submenu is open." },
  ],
  dataAttributes: [
    { name: "data-hovered", description: "The pointer is over the item." },
    { name: "data-pressed", description: "The item is being pressed." },
    { name: "data-selected", description: "The item is selected." },
    { name: "data-focused", description: "The item has focus." },
    { name: "data-focus-visible", description: "The item has keyboard focus." },
    { name: "data-disabled", description: "The item is disabled." },
  ],
  keys: [
    {
      key: "Enter / Space",
      action: "Runs the action and selects; closes the menu unless it selects several.",
    },
    { key: "ArrowRight", action: "On a submenu item, opens the submenu." },
  ],
  a11y: {
    role: "menuitem | menuitemradio | menuitemcheckbox",
    name: "its text, or aria-label",
    states: ["checked", "disabled", "expanded"],
    notes: [
      "menuitemradio in a single-selection menu, menuitemcheckbox in a multiple-selection one.",
      "In a menu with a selectionMode the item publishes checked: true while it is selected.",
      'An item with a submenu is expanded or collapsed and carries data-state="open" while the submenu is open.',
    ],
  },
  source: `/** The check stands in a column of its own, so every label starts at the same place. */
const checked =
  (label: string) =>
  ({ isSelected }: { isSelected: boolean }) => (
    <>
      <span className="w-[3ch] shrink-0">{isSelected ? <Icon name="check" /> : null}</span>
      {label}
    </>
  );

const Demo = () => (
  <Menu aria-label="File" selectionMode="multiple" defaultSelectedKeys={["bold"]}>
    <MenuItem id="bold" textValue="Bold">
      {checked("Bold")}
    </MenuItem>
    <MenuItem id="italic" textValue="Italic">
      {checked("Italic")}
    </MenuItem>
    <MenuItem id="strike" textValue="Strikethrough" isDisabled>
      {checked("Strikethrough")}
    </MenuItem>
  </Menu>
);`,
};

export default doc;
