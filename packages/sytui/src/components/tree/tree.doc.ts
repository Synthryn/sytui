import { createElement } from "react";
import { Button } from "../button/button.ts";
import type { ComponentDoc } from "../shared/doc.ts";
import { Tree } from "./tree.ts";
import { TreeItem, type TreeItemRenderProps } from "./tree-item.ts";
import { TreeItemContent } from "./tree-item-content.ts";

// #region demo
const row = (label: string) => (values: TreeItemRenderProps) => [
  values.hasChildItems
    ? createElement(
        Button,
        { key: "chevron", slot: "chevron", className: "flex" },
        values.isExpanded ? "▾" : "▸",
      )
    : createElement("text", { key: "chevron" }, " "),
  createElement("text", { key: "label" }, label),
];

const Demo = () =>
  createElement(
    Tree,
    {
      "aria-label": "Files",
      selectionMode: "multiple",
      defaultExpandedKeys: ["docs"],
      defaultSelectedKeys: ["notes"],
      disabledKeys: ["old"],
    },
    createElement(
      TreeItem,
      { id: "docs", textValue: "Documents" },
      createElement(TreeItemContent, { children: row("Documents") }),
      createElement(
        TreeItem,
        { id: "notes", textValue: "Notes" },
        createElement(TreeItemContent, { children: row("Notes") }),
      ),
      createElement(
        TreeItem,
        { id: "old", textValue: "Old" },
        createElement(TreeItemContent, { children: row("Old") }),
      ),
    ),
    createElement(
      TreeItem,
      { id: "src", textValue: "Source" },
      createElement(TreeItemContent, { children: row("Source") }),
      createElement(
        TreeItem,
        { id: "main", textValue: "main.ts" },
        createElement(TreeItemContent, { children: row("main.ts") }),
      ),
    ),
  );
// #endregion

export default {
  name: "Tree",
  slug: "tree",
  group: "Selection",
  description:
    "A hierarchy of rows that expand and collapse, with typeahead and single or multiple selection. It is one Tab stop; Up and Down move between rows, Right and Left expand, collapse and step through the levels.",
  Demo,
  variants: [
    {
      title: "Dynamic items and controlled expansion",
      Demo: () =>
        createElement(Tree<{ id: string; children?: { id: string }[] }>, {
          "aria-label": "Outline",
          expandedKeys: ["alpha"],
          items: [{ id: "alpha", children: [{ id: "one" }, { id: "two" }] }, { id: "beta" }],
          children: (item) =>
            createElement(
              TreeItem,
              { id: item.id, textValue: item.id },
              createElement(TreeItemContent, { children: item.id }),
              ...(item.children ?? []).map((child) =>
                createElement(
                  TreeItem,
                  { id: child.id, key: child.id, textValue: child.id },
                  createElement(TreeItemContent, { children: child.id }),
                ),
              ),
            ),
        }),
    },
    {
      title: "Empty",
      Demo: () =>
        createElement(Tree, {
          "aria-label": "Results",
          renderEmptyState: () => "No results",
          children: [],
        }),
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
      name: "expandedKeys",
      type: "Iterable<Key>",
      description: "The expanded items (controlled).",
    },
    {
      name: "defaultExpandedKeys",
      type: "Iterable<Key>",
      description: "The items expanded at first (uncontrolled).",
    },
    {
      name: "onExpandedChange",
      type: "(keys: Set<Key>) => void",
      description: "Called with the new set of expanded keys.",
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
    { name: "aria-label", type: "string", description: "Names the tree." },
    { name: "aria-labelledby", type: "string", description: "Id of the element naming the tree." },
    {
      name: "slot",
      type: "string | null",
      description: "Names the slot of TreeContext to read.",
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
      description: "TreeItems, or a function of each of `items`.",
    },
    { name: "ref", type: "Ref<DirectHandle>", description: "The tree's host element." },
  ],
  renderProps: [
    { name: "isEmpty", type: "boolean", description: "The tree has no items." },
    { name: "isFocused", type: "boolean", description: "Focus is on one of the rows." },
    { name: "isFocusWithin", type: "boolean", description: "Focus is on one of the rows." },
  ],
  dataAttributes: [
    { name: "data-empty", description: "Present while the tree has no items." },
    { name: "data-focused", description: "Present while a row has focus." },
    { name: "data-focus-within", description: "Present while a row has focus." },
  ],
  keys: [
    { key: "Tab", action: "Moves focus into the tree (one stop) and out of it." },
    { key: "ArrowDown / ArrowUp", action: "Moves to the next or previous visible row." },
    {
      key: "ArrowRight",
      action:
        "Expands a collapsed row; on an expanded row moves to its first child; on a row without children moves into its buttons. ArrowLeft in right-to-left.",
    },
    {
      key: "ArrowLeft",
      action:
        "Collapses an expanded row; otherwise moves to the parent row. ArrowRight in right-to-left.",
    },
    { key: "Home / End", action: "Moves to the first or last visible row." },
    { key: "PageDown / PageUp", action: "Moves one visible page." },
    { key: "Space", action: "Selects or toggles the focused row." },
    {
      key: "Enter",
      action: "Runs the action of the focused row, or selects it when it has none.",
    },
    {
      key: "Shift+Arrow / Home / End",
      action: "Extends the selection from the anchor (multiple).",
    },
    { key: "Ctrl+A", action: "Selects every visible row (multiple)." },
    { key: "Escape", action: "Clears the selection." },
    {
      key: "Typing",
      action: "Moves focus to the next visible row whose text starts with what was typed.",
    },
  ],
  a11y: {
    role: "tree",
    name: "aria-label",
    states: ["disabled", "expanded", "selected"],
    notes: [
      "Rows are flat `treeitem` elements, not nested groups; each carries `aria-level`, `aria-posinset`, `aria-setsize` and, when it has children, `aria-expanded`. The accessibility snapshot publishes only `expanded` and `selected` so far: level, position and set size are on the element props but not in the snapshot.",
      "Roving focus: one row is the Tab stop, the focused one else the first selected else the first.",
      'A `Button slot="chevron"` inside a row expands and collapses it and is named Expand or Collapse; it is off the Tab walk.',
      "Rows are indented two cells per level. Inside `<Virtualizer>` only the visible rows near the viewport are mounted (the tree scrolls itself; give it a height).",
    ],
  },
  source: `const row = (label: string) => (values: TreeItemRenderProps) => [
  values.hasChildItems
    ? createElement(
        Button,
        { key: "chevron", slot: "chevron", className: "flex" },
        values.isExpanded ? "▾" : "▸",
      )
    : createElement("text", { key: "chevron" }, " "),
  createElement("text", { key: "label" }, label),
];

const Demo = () =>
  createElement(
    Tree,
    {
      "aria-label": "Files",
      selectionMode: "multiple",
      defaultExpandedKeys: ["docs"],
      defaultSelectedKeys: ["notes"],
      disabledKeys: ["old"],
    },
    createElement(
      TreeItem,
      { id: "docs", textValue: "Documents" },
      createElement(TreeItemContent, { children: row("Documents") }),
      createElement(
        TreeItem,
        { id: "notes", textValue: "Notes" },
        createElement(TreeItemContent, { children: row("Notes") }),
      ),
      createElement(
        TreeItem,
        { id: "old", textValue: "Old" },
        createElement(TreeItemContent, { children: row("Old") }),
      ),
    ),
    createElement(
      TreeItem,
      { id: "src", textValue: "Source" },
      createElement(TreeItemContent, { children: row("Source") }),
      createElement(
        TreeItem,
        { id: "main", textValue: "main.ts" },
        createElement(TreeItemContent, { children: row("main.ts") }),
      ),
    ),
  );`,
} satisfies ComponentDoc;
