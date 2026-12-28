import type { ComponentDoc } from "../shared/doc.ts";
import {
  Button,
  Icon,
  Tree,
  TreeItem,
  TreeItemContent,
  type TreeItemRenderProps,
} from "@synthryn/sytui";

// #region demo
/** A chevron where the row has children, a blank cell where it has none, then the text: names line up at every level. */
const content =
  (name: string) =>
  ({ hasChildItems, isExpanded, level }: TreeItemRenderProps) => (
    <>
      {hasChildItems ? (
        <Button slot="chevron" className="w-[4ch]">
          <Icon name={isExpanded ? "chevron-down" : "chevron-right"} />
        </Button>
      ) : (
        <span className="w-[4ch]"> </span>
      )}
      <span>{`${name} (level ${String(level)})`}</span>
    </>
  );

const Demo = () => (
  <Tree aria-label="Outline" defaultExpandedKeys={["alpha"]}>
    <TreeItem id="alpha" textValue="Alpha">
      <TreeItemContent>{content("Alpha")}</TreeItemContent>
      <TreeItem id="beta" textValue="Beta">
        <TreeItemContent>{content("Beta")}</TreeItemContent>
      </TreeItem>
    </TreeItem>
  </Tree>
);
// #endregion

const doc: ComponentDoc = {
  name: "TreeItemContent",
  slug: "tree-item-content",
  group: "Selection",
  description:
    'The content of a TreeItem, before the items nested in it. Give it a function to draw the row from its state, and a Button slot="chevron" to toggle it.',
  Demo,
  props: [
    {
      name: "children",
      type: "ReactNode | (values) => ReactNode",
      description: "The row's content, or a function of the row's state.",
    },
  ],
  renderProps: [
    { name: "hasChildItems", type: "boolean", description: "The row has nested items." },
    { name: "level", type: "number", description: "Depth in the tree, 1 for a root row." },
    { name: "isExpanded", type: "boolean", description: "The row's nested items are shown." },
    { name: "isSelected", type: "boolean", description: "The row is selected." },
    { name: "isFocused", type: "boolean", description: "The row has focus." },
    {
      name: "isFocusVisible",
      type: "boolean",
      description: "The row has focus from the keyboard.",
    },
    { name: "isHovered", type: "boolean", description: "The pointer is over the row." },
    { name: "isPressed", type: "boolean", description: "A mouse button is held on the row." },
    { name: "isDisabled", type: "boolean", description: "The row is disabled." },
    {
      name: "selectionMode",
      type: '"none" | "single" | "multiple"',
      description: "The tree's selection mode.",
    },
    { name: "hasAction", type: "boolean", description: "A press or Enter runs an action." },
  ],
  dataAttributes: [],
  keys: [],
  a11y: {
    role: "treeitem",
    name: "text content",
    states: ["expanded", "selected"],
    notes: [
      'A `Button slot="chevron"` inside the content is named Expand or Collapse and toggles the row; it is off the Tab walk. Render it only when `hasChildItems` is set.',
    ],
  },
  source: `/** A chevron where the row has children, a blank cell where it has none, then the text: names line up at every level. */
const content =
  (name: string) =>
  ({ hasChildItems, isExpanded, level }: TreeItemRenderProps) => (
    <>
      {hasChildItems ? (
        <Button slot="chevron" className="w-[4ch]">
          <Icon name={isExpanded ? "chevron-down" : "chevron-right"} />
        </Button>
      ) : (
        <span className="w-[4ch]"> </span>
      )}
      <span>{\`\${name} (level \${String(level)})\`}</span>
    </>
  );

const Demo = () => (
  <Tree aria-label="Outline" defaultExpandedKeys={["alpha"]}>
    <TreeItem id="alpha" textValue="Alpha">
      <TreeItemContent>{content("Alpha")}</TreeItemContent>
      <TreeItem id="beta" textValue="Beta">
        <TreeItemContent>{content("Beta")}</TreeItemContent>
      </TreeItem>
    </TreeItem>
  </Tree>
);`,
};

export default doc;
