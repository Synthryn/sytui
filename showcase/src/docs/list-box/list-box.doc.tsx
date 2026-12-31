import type { ComponentDoc } from "../shared/doc.ts";
import { ListBox, ListBoxItem, ListLayout, Virtualizer } from "@synthryn/sytui";

// #region demo
const Demo = () => (
  <ListBox aria-label="Fruit" selectionMode="multiple" defaultSelectedKeys={["banana"]}>
    <ListBoxItem id="apple">Apple</ListBoxItem>
    <ListBoxItem id="banana">Banana</ListBoxItem>
    <ListBoxItem id="cherry">Cherry</ListBoxItem>
  </ListBox>
);
// #endregion

// #region variant: Dynamic items and a disabled item
const DynamicItemsAndADisabledItem = () => (
  <ListBox<{ id: string }>
    aria-label="Letters"
    selectionMode="single"
    disabledKeys={["b"]}
    items={[{ id: "a" }, { id: "b" }, { id: "c" }]}
  >
    {(item) => <ListBoxItem id={item.id}>{item.id.toUpperCase()}</ListBoxItem>}
  </ListBox>
);
// #endregion

// #region variant: Horizontal
const Horizontal = () => (
  <ListBox aria-label="Size" orientation="horizontal" selectionMode="single">
    <ListBoxItem id="s">S</ListBoxItem>
    <ListBoxItem id="m">M</ListBoxItem>
    <ListBoxItem id="l">L</ListBoxItem>
  </ListBox>
);
// #endregion

// #region variant: Empty
const Empty = () => (
  <ListBox aria-label="Results" renderEmptyState={() => "No results"}>
    {[]}
  </ListBox>
);
// #endregion

// #region variant: Many rows
const ManyRows = () => (
  <Virtualizer layout={ListLayout}>
    <ListBox
      aria-label="Lines"
      selectionMode="single"
      className="h-[8lh]"
      items={Array.from({ length: 10_000 }, (_, id) => ({ id }))}
    >
      {(item) => <ListBoxItem id={item.id}>{`Line ${item.id + 1}`}</ListBoxItem>}
    </ListBox>
  </Virtualizer>
);
// #endregion

const doc: ComponentDoc = {
  name: "ListBox",
  slug: "list-box",
  group: "Selection",
  description:
    "A list of options with keyboard navigation, typeahead and single or multiple selection. It is one Tab stop; the arrow keys move between options.",
  Demo,
  variants: [
    {
      title: "Dynamic items and a disabled item",
      Demo: DynamicItemsAndADisabledItem,
      source: `const DynamicItemsAndADisabledItem = () => (
  <ListBox<{ id: string }>
    aria-label="Letters"
    selectionMode="single"
    disabledKeys={["b"]}
    items={[{ id: "a" }, { id: "b" }, { id: "c" }]}
  >
    {(item) => <ListBoxItem id={item.id}>{item.id.toUpperCase()}</ListBoxItem>}
  </ListBox>
);`,
    },
    {
      title: "Horizontal",
      Demo: Horizontal,
      source: `const Horizontal = () => (
  <ListBox aria-label="Size" orientation="horizontal" selectionMode="single">
    <ListBoxItem id="s">S</ListBoxItem>
    <ListBoxItem id="m">M</ListBoxItem>
    <ListBoxItem id="l">L</ListBoxItem>
  </ListBox>
);`,
    },
    {
      title: "Empty",
      Demo: Empty,
      source: `const Empty = () => (
  <ListBox aria-label="Results" renderEmptyState={() => "No results"}>
    {[]}
  </ListBox>
);`,
    },
    {
      title: "Many rows",
      Demo: ManyRows,
      source: `const ManyRows = () => (
  <Virtualizer layout={ListLayout}>
    <ListBox
      aria-label="Lines"
      selectionMode="single"
      className="h-[8lh]"
      items={Array.from({ length: 10_000 }, (_, id) => ({ id }))}
    >
      {(item) => <ListBoxItem id={item.id}>{\`Line \${item.id + 1}\`}</ListBoxItem>}
    </ListBox>
  </Virtualizer>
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
      name: "selectionMode",
      type: '"none" | "single" | "multiple"',
      default: '"none"',
      description: "How many items can be selected.",
    },
    {
      name: "selectionBehavior",
      type: '"toggle" | "replace"',
      default: '"toggle"',
      description:
        "Toggle: a press adds or removes an item. Replace: a press selects only that item, Shift extends, Ctrl toggles.",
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
      description: "Items that cannot be focused or selected.",
    },
    {
      name: "disabledBehavior",
      type: '"all" | "selection"',
      default: '"all"',
      description: "`selection` keeps disabled items focusable and only blocks selecting them.",
    },
    {
      name: "disallowEmptySelection",
      type: "boolean",
      default: "false",
      description: "The last selected item cannot be deselected.",
    },
    {
      name: "onAction",
      type: "(key: Key) => void",
      description: "Called when an item that has an action is pressed or Enter is pressed on it.",
    },
    {
      name: "orientation",
      type: '"horizontal" | "vertical"',
      default: '"vertical"',
      description:
        "Horizontal lists navigate with Left and Right, mirrored in right-to-left locales.",
    },
    {
      name: "autoFocus",
      type: 'boolean | "first" | "last"',
      description: "Focuses an item on mount: the first selected, else the first or last.",
    },
    {
      name: "shouldFocusWrap",
      type: "boolean",
      default: "false",
      description: "Arrowing past either end continues at the other.",
    },
    {
      name: "escapeKeyBehavior",
      type: '"clearSelection" | "none"',
      default: '"clearSelection"',
      description: "What Escape does with a selection.",
    },
    {
      name: "disallowTypeAhead",
      type: "boolean",
      default: "false",
      description: "Typing does not move focus.",
    },
    {
      name: "disallowSelectAll",
      type: "boolean",
      default: "false",
      description: "Ctrl+A does not select every item.",
    },
    {
      name: "renderEmptyState",
      type: "(values) => ReactNode",
      description: "What to show while there are no items.",
    },
    { name: "aria-label", type: "string", description: "Names the list." },
    { name: "aria-labelledby", type: "string", description: "Id of the element naming the list." },
    {
      name: "slot",
      type: "string | null",
      description: "Names the slot of ListBoxContext to read.",
    },
    {
      name: "dragAndDropHooks",
      type: "DragAndDropHooks",
      description: "Drag and drop from useDragAndDrop.",
    },
    {
      name: "shouldFocusOnHover",
      type: "boolean",
      description: "Hovering an item focuses it, so one row is highlighted for pointer and keys.",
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
      description: "ListBoxItems and ListBoxSections, or a function of each of `items`.",
    },
    { name: "ref", type: "Ref<DirectHandle>", description: "The list's host element." },
  ],
  renderProps: [
    { name: "isEmpty", type: "boolean", description: "The list has no items." },
    { name: "isFocused", type: "boolean", description: "Focus is on one of the items." },
    { name: "isFocusWithin", type: "boolean", description: "Focus is on one of the items." },
    { name: "orientation", type: '"horizontal" | "vertical"', description: "The layout axis." },
  ],
  dataAttributes: [
    { name: "data-empty", description: "Present while the list has no items." },
    { name: "data-focused", description: "Present while an item has focus." },
    { name: "data-focus-within", description: "Present while an item has focus." },
    { name: "data-orientation", description: "The layout axis, horizontal or vertical." },
  ],
  keys: [
    { key: "Tab", action: "Moves focus into the list (one stop) and out of it." },
    { key: "ArrowDown / ArrowUp", action: "Moves to the next or previous item." },
    {
      key: "ArrowRight / ArrowLeft",
      action: "Moves along a horizontal list; mirrored in right-to-left.",
    },
    { key: "Home / End", action: "Moves to the first or last item." },
    { key: "PageDown / PageUp", action: "Moves one visible page." },
    { key: "Space", action: "Selects or toggles the focused item." },
    {
      key: "Enter",
      action: "Runs the action of the focused item, or selects it when it has none.",
    },
    {
      key: "Shift+Arrow / Home / End",
      action: "Extends the selection from the anchor (multiple).",
    },
    { key: "Ctrl+A", action: "Selects every item (multiple)." },
    { key: "Escape", action: "Clears the selection." },
    {
      key: "Typing",
      action: "Moves focus to the next item whose text starts with what was typed.",
    },
  ],
  a11y: {
    role: "listbox",
    name: "aria-label",
    states: ["disabled", "selected", "multiselectable"],
    notes: [
      "Items are options; `aria-multiselectable` is set in multiple mode (published as `multiselectable`).",
      "Roving focus: one item is the Tab stop, the focused one else the first selected else the first.",
      "Inside `<Virtualizer layout={ListLayout}>` only the rows near the viewport are mounted (the list scrolls itself; give it a height). Rows are one cell high unless `layoutOptions.rowHeight` says otherwise, and all have that one height (use VirtualFeed for rows of uneven height); the focused row, the Tab stop and the first row stay mounted.",
    ],
  },
  source: `const Demo = () => (
  <ListBox aria-label="Fruit" selectionMode="multiple" defaultSelectedKeys={["banana"]}>
    <ListBoxItem id="apple">Apple</ListBoxItem>
    <ListBoxItem id="banana">Banana</ListBoxItem>
    <ListBoxItem id="cherry">Cherry</ListBoxItem>
  </ListBox>
);`,
};

export default doc;
