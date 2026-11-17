import { Button } from "../button/button.ts";
import type { ComponentDoc } from "../shared/doc.ts";
import { Tree } from "./tree.ts";
import { TreeItem } from "./tree-item.ts";
import { TreeItemContent } from "./tree-item-content.ts";

// #region demo
const Demo = () => (
  <Tree
    aria-label="Outline"
    selectionMode="single"
    defaultExpandedKeys={["alpha"]}
    defaultSelectedKeys={["first"]}
    disabledKeys={["second"]}
  >
    <TreeItem id="alpha" textValue="Alpha">
      <TreeItemContent>Alpha</TreeItemContent>
      <TreeItem id="first" textValue="First">
        <TreeItemContent>First</TreeItemContent>
      </TreeItem>
      <TreeItem id="second" textValue="Second">
        <TreeItemContent>Second</TreeItemContent>
      </TreeItem>
    </TreeItem>
  </Tree>
);
// #endregion

// #region variant: Reached by Tab from another control
const ReachedByTabFromAnotherControl = () => (
  <div className="flex flex-col gap-1">
    <Button variant="secondary">Before</Button>
    <Tree aria-label="Steps" defaultExpandedKeys={["one"]}>
      <TreeItem id="one" textValue="One">
        <TreeItemContent>One</TreeItemContent>
        <TreeItem id="two" textValue="Two">
          <TreeItemContent>Two</TreeItemContent>
        </TreeItem>
      </TreeItem>
    </Tree>
    <span className="text-muted-foreground">Tab from the button lands on the tree: one stop.</span>
  </div>
);
// #endregion

export default {
  name: "TreeItem",
  slug: "tree-item",
  group: "Selection",
  description:
    "One row of a Tree: a TreeItemContent first, then the TreeItems nested below it. Its id is the key; string content, textValue or aria-label give the text typeahead matches.",
  Demo,
  variants: [
    {
      title: "Reached by Tab from another control",
      Demo: ReachedByTabFromAnotherControl,
      source: `const ReachedByTabFromAnotherControl = () => (
  <div className="flex flex-col gap-1">
    <Button variant="secondary">Before</Button>
    <Tree aria-label="Steps" defaultExpandedKeys={["one"]}>
      <TreeItem id="one" textValue="One">
        <TreeItemContent>One</TreeItemContent>
        <TreeItem id="two" textValue="Two">
          <TreeItemContent>Two</TreeItemContent>
        </TreeItem>
      </TreeItem>
    </Tree>
    <span className="text-muted-foreground">Tab from the button lands on the tree: one stop.</span>
  </div>
);`,
    },
  ],
  props: [
    { name: "id", type: "Key", description: "The item's key; unique in the whole tree." },
    {
      name: "textValue",
      type: "string",
      description: "The text typeahead matches when the content is not a string.",
    },
    { name: "aria-label", type: "string", description: "Names the row when it has no text." },
    { name: "isDisabled", type: "boolean", description: "Not focusable and not selectable." },
    {
      name: "hasChildItems",
      type: "boolean",
      description: "Shows the row as expandable though its nested items are not there yet.",
    },
    {
      name: "onAction",
      type: "() => void",
      description: "Runs when the row is pressed or Enter is pressed on it.",
    },
    {
      name: "onHoverStart",
      type: "(event: StateEvent) => void",
      description: "The pointer enters the row.",
    },
    {
      name: "onHoverEnd",
      type: "(event: StateEvent) => void",
      description: "The pointer leaves the row.",
    },
    {
      name: "onHoverChange",
      type: "(isHovering: boolean) => void",
      description: "Hover started or ended.",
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
      type: "ReactNode",
      description: "A TreeItemContent, then nested TreeItems or a Collection of them.",
    },
  ],
  renderProps: [
    { name: "isHovered", type: "boolean", description: "The pointer is over the row." },
    { name: "isPressed", type: "boolean", description: "A mouse button is held on the row." },
    { name: "isSelected", type: "boolean", description: "The row is selected." },
    { name: "isFocused", type: "boolean", description: "The row has focus." },
    {
      name: "isFocusVisible",
      type: "boolean",
      description: "The row has focus from the keyboard.",
    },
    { name: "isDisabled", type: "boolean", description: "The row is disabled." },
    {
      name: "selectionMode",
      type: '"none" | "single" | "multiple"',
      description: "The tree's selection mode.",
    },
    {
      name: "selectionBehavior",
      type: '"toggle" | "replace"',
      description: "The tree's selection behavior.",
    },
    { name: "allowsSelection", type: "boolean", description: "A press can select the row." },
    { name: "hasAction", type: "boolean", description: "A press or Enter runs an action." },
    { name: "hasChildItems", type: "boolean", description: "The row has nested items." },
    { name: "level", type: "number", description: "Depth in the tree, 1 for a root row." },
    { name: "isExpanded", type: "boolean", description: "The row's nested items are shown." },
  ],
  dataAttributes: [
    { name: "data-hovered", description: "Present while the pointer is over the row." },
    { name: "data-pressed", description: "Present while a mouse button is held on the row." },
    { name: "data-selected", description: "Present while the row is selected." },
    { name: "data-focused", description: "Present while the row has focus." },
    {
      name: "data-focus-visible",
      description: "Present while the row has focus from the keyboard.",
    },
    { name: "data-disabled", description: "Present while the row is disabled." },
    { name: "data-expanded", description: "Present while the row's nested items are shown." },
    { name: "data-has-child-items", description: "Present on a row with nested items." },
    { name: "data-level", description: "The depth in the tree, 1 for a root row." },
  ],
  keys: [
    { key: "Space", action: "Selects or toggles the row." },
    { key: "Enter", action: "Runs the row's action, or selects it when it has none." },
    {
      key: "ArrowRight / ArrowLeft",
      action: "Expands or collapses the row, or moves to its child or parent.",
    },
  ],
  a11y: {
    role: "treeitem",
    name: "text content or aria-label",
    states: ["disabled", "expanded", "selected", "level", "posInSet", "setSize"],
    notes: [
      "`aria-expanded` is set only on a row with nested items; `aria-level`, `aria-posinset` and `aria-setsize` describe its place among its siblings and are published as `level`, `posInSet` and `setSize`.",
      "A wrapper component that only forwards props to TreeItem works as an item type; one that uses hooks needs asCollectionItem(Wrapper, TreeItem).",
    ],
  },
  source: `const Demo = () => (
  <Tree
    aria-label="Outline"
    selectionMode="single"
    defaultExpandedKeys={["alpha"]}
    defaultSelectedKeys={["first"]}
    disabledKeys={["second"]}
  >
    <TreeItem id="alpha" textValue="Alpha">
      <TreeItemContent>Alpha</TreeItemContent>
      <TreeItem id="first" textValue="First">
        <TreeItemContent>First</TreeItemContent>
      </TreeItem>
      <TreeItem id="second" textValue="Second">
        <TreeItemContent>Second</TreeItemContent>
      </TreeItem>
    </TreeItem>
  </Tree>
);`,
} satisfies ComponentDoc;
