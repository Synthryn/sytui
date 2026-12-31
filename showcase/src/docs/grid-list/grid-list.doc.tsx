import type { ComponentDoc } from "../shared/doc.ts";
import { Button, Checkbox, GridList, GridListItem } from "@synthryn/sytui";

// #region demo
const Demo = () => (
  <GridList aria-label="Files" selectionMode="multiple" defaultSelectedKeys={["notes"]}>
    <GridListItem id="notes" textValue="Notes">
      <Checkbox slot="selection" />
      <span>Notes</span>
      <Button aria-label="Share Notes" variant="secondary">
        Share
      </Button>
    </GridListItem>
    <GridListItem id="plan" textValue="Plan">
      <Checkbox slot="selection" />
      <span>Plan</span>
      <Button aria-label="Share Plan" variant="secondary">
        Share
      </Button>
    </GridListItem>
  </GridList>
);
// #endregion

// #region variant: Row actions
const RowActions = () => (
  <GridList aria-label="Tasks" onAction={() => undefined}>
    <GridListItem id="write">Write</GridListItem>
    <GridListItem id="ship">Ship</GridListItem>
  </GridList>
);
// #endregion

// #region variant: Empty
const Empty = () => (
  <GridList aria-label="Results" renderEmptyState={() => "No results"}>
    {[]}
  </GridList>
);
// #endregion

const doc: ComponentDoc = {
  name: "GridList",
  slug: "grid-list",
  group: "Selection",
  description:
    "A list of rows that can hold buttons and a selection checkbox. It is one Tab stop; Up and Down move between rows, Left and Right between a row and its controls.",
  Demo,
  variants: [
    {
      title: "Row actions",
      Demo: RowActions,
      source: `const RowActions = () => (
  <GridList aria-label="Tasks" onAction={() => undefined}>
    <GridListItem id="write">Write</GridListItem>
    <GridListItem id="ship">Ship</GridListItem>
  </GridList>
);`,
    },
    {
      title: "Empty",
      Demo: Empty,
      source: `const Empty = () => (
  <GridList aria-label="Results" renderEmptyState={() => "No results"}>
    {[]}
  </GridList>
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
      description: "Called when a row that has an action is pressed or Enter is pressed on it.",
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
      name: "dragAndDropHooks",
      type: "DragAndDropHooks",
      description: "Drag and drop from useDragAndDrop.",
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
      description: "GridListItems, or a function of each of `items`.",
    },
    { name: "ref", type: "Ref<DirectHandle>", description: "The list's host element." },
  ],
  renderProps: [
    { name: "isEmpty", type: "boolean", description: "The list has no items." },
    { name: "isFocused", type: "boolean", description: "Focus is on a row or inside one." },
    { name: "isFocusWithin", type: "boolean", description: "Focus is on a row or inside one." },
  ],
  dataAttributes: [
    { name: "data-empty", description: "Present while the list has no items." },
    { name: "data-focused", description: "Present while a row or its content has focus." },
    { name: "data-focus-within", description: "Present while a row or its content has focus." },
  ],
  keys: [
    { key: "Tab", action: "Moves focus into the list (one stop) and out of it." },
    { key: "ArrowDown / ArrowUp", action: "Moves to the next or previous row." },
    {
      key: "ArrowRight / ArrowLeft",
      action:
        "Moves from the row to its first control and between controls; back to the row from the first. Mirrored in right-to-left.",
    },
    { key: "Home / End", action: "Moves to the first or last row." },
    { key: "PageDown / PageUp", action: "Moves one visible page." },
    { key: "Space", action: "Selects or toggles the focused row." },
    { key: "Enter", action: "Runs the action of the focused row, or selects it when it has none." },
    {
      key: "Shift+Arrow / Home / End",
      action: "Extends the selection from the anchor (multiple).",
    },
    { key: "Ctrl+A", action: "Selects every row (multiple)." },
    { key: "Escape", action: "Clears the selection." },
    { key: "Typing", action: "Moves focus to the next row whose text starts with what was typed." },
  ],
  a11y: {
    role: "grid",
    name: "aria-label",
    states: ["disabled", "selected", "multiselectable"],
    notes: [
      'With `dragAndDropHooks`, a drop position is marked by a `DropIndicator`, documented on the List Box page: a thin line between rows and a "Drop here" label for a drop on the collection.',
      "Rows are `row` elements holding one `gridcell`; `aria-multiselectable` is set in multiple mode and published as `multiselectable`.",
      "Roving focus: one row is the Tab stop. Buttons and the selection checkbox inside rows are off the Tab walk and reached with Left and Right.",
      'A `Checkbox slot="selection"` in a row selects that row and is named "Select" plus the row\'s text.',
    ],
  },
  source: `const Demo = () => (
  <GridList aria-label="Files" selectionMode="multiple" defaultSelectedKeys={["notes"]}>
    <GridListItem id="notes" textValue="Notes">
      <Checkbox slot="selection" />
      <span>Notes</span>
      <Button aria-label="Share Notes" variant="secondary">
        Share
      </Button>
    </GridListItem>
    <GridListItem id="plan" textValue="Plan">
      <Checkbox slot="selection" />
      <span>Plan</span>
      <Button aria-label="Share Plan" variant="secondary">
        Share
      </Button>
    </GridListItem>
  </GridList>
);`,
};

export default doc;
