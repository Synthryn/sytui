# Tree

<!-- Generated from tree.doc.tsx by scripts/docs/components.mjs. Do not edit by hand. -->

Group: Selection. To see it live, run `npm run showcase` and open **Tree**.

A hierarchy of rows that expand and collapse, with typeahead and single or multiple selection. It is one Tab stop; Up and Down move between rows, Right and Left expand, collapse and step through the levels.

## Example

```tsx
const row = (label: string) => (values: TreeItemRenderProps) => (
  <>
    {values.hasChildItems ? (
      <Button slot="chevron" className="flex">
        {values.isExpanded ? "▾" : "▸"}
      </Button>
    ) : (
      <span> </span>
    )}
    <span>{label}</span>
  </>
);

const Demo = () => (
  <Tree
    aria-label="Files"
    selectionMode="multiple"
    defaultExpandedKeys={["docs"]}
    defaultSelectedKeys={["notes"]}
    disabledKeys={["old"]}
  >
    <TreeItem id="docs" textValue="Documents">
      <TreeItemContent>{row("Documents")}</TreeItemContent>
      <TreeItem id="notes" textValue="Notes">
        <TreeItemContent>{row("Notes")}</TreeItemContent>
      </TreeItem>
      <TreeItem id="old" textValue="Old">
        <TreeItemContent>{row("Old")}</TreeItemContent>
      </TreeItem>
    </TreeItem>
    <TreeItem id="src" textValue="Source">
      <TreeItemContent>{row("Source")}</TreeItemContent>
      <TreeItem id="main" textValue="main.ts">
        <TreeItemContent>{row("main.ts")}</TreeItemContent>
      </TreeItem>
    </TreeItem>
  </Tree>
);
```

### Dynamic items and controlled expansion

```tsx
type OutlineNode = { id: string; children?: OutlineNode[] };

const outline: OutlineNode[] = [
  { id: "alpha", children: [{ id: "one" }, { id: "two" }] },
  { id: "beta" },
];

const outlineLabel =
  (name: string) =>
  ({ hasChildItems, isExpanded }: TreeItemRenderProps) => (
    <>
      {hasChildItems ? (
        <Button slot="chevron" className="flex">
          {isExpanded ? "▾" : "▸"}
        </Button>
      ) : (
        <span> </span>
      )}
      <span>{name}</span>
    </>
  );
function Outline(): ReactElement {
  const [expanded, setExpanded] = useState<Set<Key>>(new Set(["alpha"]));
  const renderItem = (item: OutlineNode): ReactElement => (
    <TreeItem key={item.id} id={item.id} textValue={item.id}>
      <TreeItemContent>{outlineLabel(item.id)}</TreeItemContent>
      {(item.children ?? []).map(renderItem)}
    </TreeItem>
  );
  return (
    <Tree aria-label="Outline" expandedKeys={expanded} onExpandedChange={setExpanded}>
      {outline.map(renderItem)}
    </Tree>
  );
}

const DynamicItemsAndControlledExpansion = () => <Outline />;
```

### Empty

```tsx
const Empty = () => (
  <Tree aria-label="Results" renderEmptyState={() => "No results"}>
    {[]}
  </Tree>
);
```

## Props

| Prop | Type | Default | Description |
| --- | --- | --- | --- |
| `id` | `string` |  | Element id. |
| `items` | `Iterable<T>` |  | The objects `children` renders as items, when `children` is a function. |
| `dependencies` | `readonly unknown[]` |  | Values the item function reads besides the item; a change rebuilds every item. |
| `expandedKeys` | `Iterable<Key>` |  | The expanded items (controlled). |
| `defaultExpandedKeys` | `Iterable<Key>` |  | The items expanded at first (uncontrolled). |
| `onExpandedChange` | `(keys: Set<Key>) => void` |  | Called with the new set of expanded keys. |
| `selectionMode` | `"none" \| "single" \| "multiple"` | `"none"` | How many items can be selected. |
| `selectionBehavior` | `"toggle" \| "replace"` | `"toggle"` | Toggle: a press adds or removes an item. Replace: a press selects only that item, Shift extends, Ctrl toggles. |
| `selectedKeys` | `"all" \| Iterable<Key>` |  | The selected keys (controlled). |
| `defaultSelectedKeys` | `"all" \| Iterable<Key>` |  | The initially selected keys (uncontrolled). |
| `onSelectionChange` | `(keys: Selection) => void` |  | Called with the new set of keys, or "all". |
| `disabledKeys` | `Iterable<Key>` |  | Items that cannot be focused or selected. |
| `disabledBehavior` | `"all" \| "selection"` | `"all"` | `selection` keeps disabled items focusable and only blocks selecting them. |
| `disallowEmptySelection` | `boolean` | `false` | The last selected item cannot be deselected. |
| `onAction` | `(key: Key) => void` |  | Called when an item that has an action is pressed or Enter is pressed on it. |
| `autoFocus` | `boolean \| "first" \| "last"` |  | Focuses an item on mount: the first selected, else the first or last. |
| `shouldFocusWrap` | `boolean` | `false` | Arrowing past either end continues at the other. |
| `escapeKeyBehavior` | `"clearSelection" \| "none"` | `"clearSelection"` | What Escape does with a selection. |
| `disallowTypeAhead` | `boolean` | `false` | Typing does not move focus. |
| `disallowSelectAll` | `boolean` | `false` | Ctrl+A does not select every item. |
| `renderEmptyState` | `(values) => ReactNode` |  | What to show while there are no items. |
| `aria-label` | `string` |  | Names the tree. |
| `aria-labelledby` | `string` |  | Id of the element naming the tree. |
| `slot` | `string \| null` |  | Names the slot of TreeContext to read. |
| `className` | `string \| (values) => string` |  | Replaces the default utilities. |
| `style` | `CSSProperties \| (values) => CSSProperties` |  | Inline declarations. |
| `children` | `ReactNode \| (item: T) => ReactNode` |  | TreeItems, or a function of each of `items`. |
| `ref` | `Ref<DirectHandle>` |  | The tree's host element. |

## Render props

| Name | Type | Description |
| --- | --- | --- |
| `isEmpty` | `boolean` | The tree has no items. |
| `isFocused` | `boolean` | Focus is on one of the rows. |
| `isFocusWithin` | `boolean` | Focus is on one of the rows. |

## Data attributes

| Attribute | Description |
| --- | --- |
| `data-empty` | Present while the tree has no items. |
| `data-focused` | Present while a row has focus. |
| `data-focus-within` | Present while a row has focus. |

## Keyboard

| Key | Action |
| --- | --- |
| Tab | Moves focus into the tree (one stop) and out of it. |
| ArrowDown / ArrowUp | Moves to the next or previous visible row. |
| ArrowRight | Expands a collapsed row; on an expanded row moves to its first child; on a row without children moves into its buttons. ArrowLeft in right-to-left. |
| ArrowLeft | Collapses an expanded row; otherwise moves to the parent row. ArrowRight in right-to-left. |
| Home / End | Moves to the first or last visible row. |
| PageDown / PageUp | Moves one visible page. |
| Space | Selects or toggles the focused row. |
| Enter | Runs the action of the focused row, or selects it when it has none. |
| Shift+Arrow / Home / End | Extends the selection from the anchor (multiple). |
| Ctrl+A | Selects every visible row (multiple). |
| Escape | Clears the selection. |
| Typing | Moves focus to the next visible row whose text starts with what was typed. |

## Accessibility

- Role: tree
- Accessible name: aria-label
- States: disabled, expanded, selected, multiselectable
- Rows are flat `treeitem` elements, not nested groups; each carries `aria-level`, `aria-posinset`, `aria-setsize` and, when it has children, `aria-expanded`. The accessibility snapshot publishes them as `level`, `posInSet` and `setSize`; the tree itself is `multiselectable` in multiple mode.
- Roving focus: one row is the Tab stop, the focused one else the first selected else the first.
- A `Button slot="chevron"` inside a row expands and collapses it and is named Expand or Collapse; it is off the Tab walk.
- Rows are indented two cells per level. Inside `<Virtualizer>` only the visible rows near the viewport are mounted (the tree scrolls itself; give it a height).

## Anatomy

- `TreeItem`: One row of a Tree: a TreeItemContent first, then the TreeItems nested below it. Its id is the key; string content, textValue or aria-label give the text typeahead matches.
- `TreeItemContent`: The content of a TreeItem, before the items nested in it. Give it a function to draw the row from its state, and a Button slot="chevron" to toggle it.

## TreeItem

One row of a Tree: a TreeItemContent first, then the TreeItems nested below it. Its id is the key; string content, textValue or aria-label give the text typeahead matches.

### Example

```tsx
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
```

#### Reached by Tab from another control

```tsx
const ReachedByTabFromAnotherControl = () => (
  <div className="flex flex-col gap-1">
    <Button>Before</Button>
    <Tree aria-label="Steps">
      <TreeItem id="one" textValue="One">
        <TreeItemContent>One</TreeItemContent>
      </TreeItem>
    </Tree>
  </div>
);
```

### Props

| Prop | Type | Default | Description |
| --- | --- | --- | --- |
| `id` | `Key` |  | The item's key; unique in the whole tree. |
| `textValue` | `string` |  | The text typeahead matches when the content is not a string. |
| `aria-label` | `string` |  | Names the row when it has no text. |
| `isDisabled` | `boolean` |  | Not focusable and not selectable. |
| `hasChildItems` | `boolean` |  | Shows the row as expandable though its nested items are not there yet. |
| `onAction` | `() => void` |  | Runs when the row is pressed or Enter is pressed on it. |
| `onHoverStart` | `(event: StateEvent) => void` |  | The pointer enters the row. |
| `onHoverEnd` | `(event: StateEvent) => void` |  | The pointer leaves the row. |
| `onHoverChange` | `(isHovering: boolean) => void` |  | Hover started or ended. |
| `className` | `string \| (values) => string` |  | Replaces the default utilities. |
| `style` | `CSSProperties \| (values) => CSSProperties` |  | Inline declarations. |
| `children` | `ReactNode` |  | A TreeItemContent, then nested TreeItems or a Collection of them. |

### Render props

| Name | Type | Description |
| --- | --- | --- |
| `isHovered` | `boolean` | The pointer is over the row. |
| `isPressed` | `boolean` | A mouse button is held on the row. |
| `isSelected` | `boolean` | The row is selected. |
| `isFocused` | `boolean` | The row has focus. |
| `isFocusVisible` | `boolean` | The row has focus from the keyboard. |
| `isDisabled` | `boolean` | The row is disabled. |
| `selectionMode` | `"none" \| "single" \| "multiple"` | The tree's selection mode. |
| `selectionBehavior` | `"toggle" \| "replace"` | The tree's selection behavior. |
| `allowsSelection` | `boolean` | A press can select the row. |
| `hasAction` | `boolean` | A press or Enter runs an action. |
| `hasChildItems` | `boolean` | The row has nested items. |
| `level` | `number` | Depth in the tree, 1 for a root row. |
| `isExpanded` | `boolean` | The row's nested items are shown. |

### Data attributes

| Attribute | Description |
| --- | --- |
| `data-hovered` | Present while the pointer is over the row. |
| `data-pressed` | Present while a mouse button is held on the row. |
| `data-selected` | Present while the row is selected. |
| `data-focused` | Present while the row has focus. |
| `data-focus-visible` | Present while the row has focus from the keyboard. |
| `data-disabled` | Present while the row is disabled. |
| `data-expanded` | Present while the row's nested items are shown. |
| `data-has-child-items` | Present on a row with nested items. |
| `data-level` | The depth in the tree, 1 for a root row. |

### Keyboard

| Key | Action |
| --- | --- |
| Space | Selects or toggles the row. |
| Enter | Runs the row's action, or selects it when it has none. |
| ArrowRight / ArrowLeft | Expands or collapses the row, or moves to its child or parent. |

### Accessibility

- Role: treeitem
- Accessible name: text content or aria-label
- States: disabled, expanded, selected, level, posInSet, setSize
- `aria-expanded` is set only on a row with nested items; `aria-level`, `aria-posinset` and `aria-setsize` describe its place among its siblings and are published as `level`, `posInSet` and `setSize`.
- A wrapper component that only forwards props to TreeItem works as an item type; one that uses hooks needs asCollectionItem(Wrapper, TreeItem).

## TreeItemContent

The content of a TreeItem, before the items nested in it. Give it a function to draw the row from its state, and a Button slot="chevron" to toggle it.

### Example

```tsx
/** A chevron where the row has children, a blank cell where it has none, then the text: names line up at every level. */
const content =
  (name: string) =>
  ({ hasChildItems, isExpanded, level }: TreeItemRenderProps) => (
    <>
      {hasChildItems ? (
        <Button slot="chevron" className="flex">
          {isExpanded ? "▾" : "▸"}
        </Button>
      ) : (
        <span> </span>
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
```

### Props

| Prop | Type | Default | Description |
| --- | --- | --- | --- |
| `children` | `ReactNode \| (values) => ReactNode` |  | The row's content, or a function of the row's state. |

### Render props

| Name | Type | Description |
| --- | --- | --- |
| `hasChildItems` | `boolean` | The row has nested items. |
| `level` | `number` | Depth in the tree, 1 for a root row. |
| `isExpanded` | `boolean` | The row's nested items are shown. |
| `isSelected` | `boolean` | The row is selected. |
| `isFocused` | `boolean` | The row has focus. |
| `isFocusVisible` | `boolean` | The row has focus from the keyboard. |
| `isHovered` | `boolean` | The pointer is over the row. |
| `isPressed` | `boolean` | A mouse button is held on the row. |
| `isDisabled` | `boolean` | The row is disabled. |
| `selectionMode` | `"none" \| "single" \| "multiple"` | The tree's selection mode. |
| `hasAction` | `boolean` | A press or Enter runs an action. |

### Accessibility

- Role: treeitem
- Accessible name: text content
- States: expanded, selected
- A `Button slot="chevron"` inside the content is named Expand or Collapse and toggles the row; it is off the Tab walk. Render it only when `hasChildItems` is set.
