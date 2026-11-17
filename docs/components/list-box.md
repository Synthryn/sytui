# ListBox

<!-- Generated from list-box.doc.tsx by scripts/docs/components.mjs. Do not edit by hand. -->

Group: Selection. To see it live, run `npm run showcase` and open **ListBox**.

A list of options with keyboard navigation, typeahead and single or multiple selection. It is one Tab stop; the arrow keys move between options.

## Example

```tsx
const Demo = () => (
  <ListBox aria-label="Fruit" selectionMode="multiple" defaultSelectedKeys={["banana"]}>
    <ListBoxItem id="apple">Apple</ListBoxItem>
    <ListBoxItem id="banana">Banana</ListBoxItem>
    <ListBoxItem id="cherry">Cherry</ListBoxItem>
  </ListBox>
);
```

### Dynamic items and a disabled item

```tsx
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
```

### Horizontal

```tsx
const Horizontal = () => (
  <ListBox aria-label="Size" orientation="horizontal" selectionMode="single">
    <ListBoxItem id="s">S</ListBoxItem>
    <ListBoxItem id="m">M</ListBoxItem>
    <ListBoxItem id="l">L</ListBoxItem>
  </ListBox>
);
```

### Empty

```tsx
const Empty = () => (
  <ListBox aria-label="Results" renderEmptyState={() => "No results"}>
    {[]}
  </ListBox>
);
```

## Props

| Prop | Type | Default | Description |
| --- | --- | --- | --- |
| `id` | `string` |  | Element id. |
| `items` | `Iterable<T>` |  | The objects `children` renders as items, when `children` is a function. |
| `dependencies` | `readonly unknown[]` |  | Values the item function reads besides the item; a change rebuilds every item. |
| `selectionMode` | `"none" \| "single" \| "multiple"` | `"none"` | How many items can be selected. |
| `selectionBehavior` | `"toggle" \| "replace"` | `"toggle"` | Toggle: a press adds or removes an item. Replace: a press selects only that item, Shift extends, Ctrl toggles. |
| `selectedKeys` | `"all" \| Iterable<Key>` |  | The selected keys (controlled). |
| `defaultSelectedKeys` | `"all" \| Iterable<Key>` |  | The initially selected keys (uncontrolled). |
| `onSelectionChange` | `(keys: Selection) => void` |  | Called with the new set of keys, or "all". |
| `disabledKeys` | `Iterable<Key>` |  | Items that cannot be focused or selected. |
| `disabledBehavior` | `"all" \| "selection"` | `"all"` | `selection` keeps disabled items focusable and only blocks selecting them. |
| `disallowEmptySelection` | `boolean` | `false` | The last selected item cannot be deselected. |
| `onAction` | `(key: Key) => void` |  | Called when an item that has an action is pressed or Enter is pressed on it. |
| `orientation` | `"horizontal" \| "vertical"` | `"vertical"` | Horizontal lists navigate with Left and Right, mirrored in right-to-left locales. |
| `autoFocus` | `boolean \| "first" \| "last"` |  | Focuses an item on mount: the first selected, else the first or last. |
| `shouldFocusWrap` | `boolean` | `false` | Arrowing past either end continues at the other. |
| `escapeKeyBehavior` | `"clearSelection" \| "none"` | `"clearSelection"` | What Escape does with a selection. |
| `disallowTypeAhead` | `boolean` | `false` | Typing does not move focus. |
| `disallowSelectAll` | `boolean` | `false` | Ctrl+A does not select every item. |
| `renderEmptyState` | `(values) => ReactNode` |  | What to show while there are no items. |
| `aria-label` | `string` |  | Names the list. |
| `aria-labelledby` | `string` |  | Id of the element naming the list. |
| `slot` | `string \| null` |  | Names the slot of ListBoxContext to read. |
| `className` | `string \| (values) => string` |  | Replaces the default utilities. |
| `style` | `CSSProperties \| (values) => CSSProperties` |  | Inline declarations. |
| `children` | `ReactNode \| (item: T) => ReactNode` |  | ListBoxItems and ListBoxSections, or a function of each of `items`. |
| `ref` | `Ref<DirectHandle>` |  | The list's host element. |

## Render props

| Name | Type | Description |
| --- | --- | --- |
| `isEmpty` | `boolean` | The list has no items. |
| `isFocused` | `boolean` | Focus is on one of the items. |
| `isFocusWithin` | `boolean` | Focus is on one of the items. |
| `orientation` | `"horizontal" \| "vertical"` | The layout axis. |

## Data attributes

| Attribute | Description |
| --- | --- |
| `data-empty` | Present while the list has no items. |
| `data-focused` | Present while an item has focus. |
| `data-focus-within` | Present while an item has focus. |
| `data-orientation` | The layout axis, horizontal or vertical. |

## Keyboard

| Key | Action |
| --- | --- |
| Tab | Moves focus into the list (one stop) and out of it. |
| ArrowDown / ArrowUp | Moves to the next or previous item. |
| ArrowRight / ArrowLeft | Moves along a horizontal list; mirrored in right-to-left. |
| Home / End | Moves to the first or last item. |
| PageDown / PageUp | Moves one visible page. |
| Space | Selects or toggles the focused item. |
| Enter | Runs the action of the focused item, or selects it when it has none. |
| Shift+Arrow / Home / End | Extends the selection from the anchor (multiple). |
| Ctrl+A | Selects every item (multiple). |
| Escape | Clears the selection. |
| Typing | Moves focus to the next item whose text starts with what was typed. |

## Accessibility

- Role: listbox
- Accessible name: aria-label
- States: disabled, selected, multiselectable
- Items are options; `aria-multiselectable` is set in multiple mode (published as `multiselectable`).
- Roving focus: one item is the Tab stop, the focused one else the first selected else the first.
- Inside `<Virtualizer layout={ListLayout}>` only the rows near the viewport are mounted (the list scrolls itself; give it a height). Rows are one cell high unless `layoutOptions.rowHeight` says otherwise; the focused row, the Tab stop and the first row stay mounted.

## Anatomy

- `ListBoxItem`: One option of a ListBox. Its id is the key; string children, textValue or aria-label give the text typeahead matches.
- `ListBoxSection`: A titled group of ListBox options. A Header child names it; keyboard navigation crosses sections.
- `DropIndicator`: The mark of a drop position between two items, rendered by a collection that takes drops. Use it from `renderDropIndicator` to restyle the default.

## ListBoxItem

One option of a ListBox. Its id is the key; string children, textValue or aria-label give the text typeahead matches.

### Example

```tsx
const Demo = () => (
  <ListBox
    aria-label="Tasks"
    selectionMode="single"
    defaultSelectedKeys={["write"]}
    disabledKeys={["ship"]}
  >
    <ListBoxItem id="write">Write</ListBoxItem>
    <ListBoxItem id="review" textValue="Review">
      {({ isSelected }) => (isSelected ? "Review (picked)" : "Review")}
    </ListBoxItem>
    <ListBoxItem id="ship" textValue="Ship">
      Ship
    </ListBoxItem>
  </ListBox>
);
```

#### Reached by Tab from another control

```tsx
const ReachedByTabFromAnotherControl = () => (
  <div className="flex flex-col gap-1">
    <Button>Before</Button>
    <ListBox aria-label="Steps">
      <ListBoxItem id="one">One</ListBoxItem>
      <ListBoxItem id="two">Two</ListBoxItem>
    </ListBox>
  </div>
);
```

### Props

| Prop | Type | Default | Description |
| --- | --- | --- | --- |
| `id` | `Key` |  | The item's key; unique in the list. |
| `textValue` | `string` |  | The text typeahead matches when the children are not a string. |
| `aria-label` | `string` |  | Names the option when it has no text. |
| `isDisabled` | `boolean` |  | Not focusable and not selectable. |
| `onAction` | `() => void` |  | Runs when the item is pressed or Enter is pressed on it. |
| `onHoverStart` | `(event: StateEvent) => void` |  | The pointer enters the item. |
| `onHoverEnd` | `(event: StateEvent) => void` |  | The pointer leaves the item. |
| `onHoverChange` | `(isHovering: boolean) => void` |  | Hover started or ended. |
| `className` | `string \| (values) => string` |  | Replaces the default utilities. |
| `style` | `CSSProperties \| (values) => CSSProperties` |  | Inline declarations. |
| `children` | `ReactNode \| (values) => ReactNode` |  | The item's content. |

### Render props

| Name | Type | Description |
| --- | --- | --- |
| `isHovered` | `boolean` | The pointer is over the item. |
| `isPressed` | `boolean` | A mouse button is held on the item. |
| `isSelected` | `boolean` | The item is selected. |
| `isFocused` | `boolean` | The item has focus. |
| `isFocusVisible` | `boolean` | The item has focus from the keyboard. |
| `isDisabled` | `boolean` | The item is disabled. |
| `selectionMode` | `"none" \| "single" \| "multiple"` | The list's selection mode. |
| `selectionBehavior` | `"toggle" \| "replace"` | The list's selection behavior. |
| `allowsSelection` | `boolean` | A press can select the item. |
| `hasAction` | `boolean` | A press or Enter runs an action. |

### Data attributes

| Attribute | Description |
| --- | --- |
| `data-hovered` | Present while the pointer is over the item. |
| `data-pressed` | Present while a mouse button is held on the item. |
| `data-selected` | Present while the item is selected. |
| `data-focused` | Present while the item has focus. |
| `data-focus-visible` | Present while the item has focus from the keyboard. |
| `data-disabled` | Present while the item is disabled. |

### Keyboard

| Key | Action |
| --- | --- |
| Space | Selects or toggles the item. |
| Enter | Runs the item's action, or selects it when it has none. |

### Accessibility

- Role: option
- Accessible name: text content or aria-label
- States: disabled, selected
- A wrapper component that only forwards props to ListBoxItem works as an item type; one that uses hooks needs asCollectionItem(Wrapper, ListBoxItem).

## ListBoxSection

A titled group of ListBox options. A Header child names it; keyboard navigation crosses sections.

### Example

```tsx
const Demo = () => (
  <ListBox aria-label="Menu" selectionMode="single">
    <ListBoxSection id="fruit">
      <Header>Fruit</Header>
      <ListBoxItem id="apple">Apple</ListBoxItem>
      <ListBoxItem id="pear">Pear</ListBoxItem>
    </ListBoxSection>
    <ListBoxSection id="veg">
      <Header>Vegetables</Header>
      <ListBoxItem id="leek">Leek</ListBoxItem>
    </ListBoxSection>
  </ListBox>
);
```

### Props

| Prop | Type | Default | Description |
| --- | --- | --- | --- |
| `id` | `Key` |  | The section's key; unique in the list. |
| `aria-label` | `string` |  | Names the group when it has no Header. |
| `items` | `Iterable<T>` |  | The objects `children` renders as items, when `children` is a function. |
| `className` | `string \| (values) => string` |  | Replaces the default utilities. |
| `style` | `CSSProperties \| (values) => CSSProperties` |  | Inline declarations. |
| `children` | `ReactNode \| (item: T) => ReactNode` |  | A Header first, then ListBoxItems; or a function of each of `items`. |

### Keyboard

| Key | Action |
| --- | --- |
| ArrowDown / ArrowUp | Moves across section boundaries. |

### Accessibility

- Role: group
- Accessible name: its Header, or aria-label
- The group is labelled by the Header element it contains.

## DropIndicator

The mark of a drop position between two items, rendered by a collection that takes drops. Use it from `renderDropIndicator` to restyle the default.

### Example

```tsx
const Demo = () => (
  <div className="flex flex-col">
    <span>Apple</span>
    <DropIndicator target={{ type: "item", key: "banana", dropPosition: "before" }} />
    <span>Banana</span>
  </div>
);
```

#### Custom content

```tsx
const CustomContent = () => (
  <DropIndicator
    target={{ type: "item", key: "banana", dropPosition: "after" }}
    className="text-primary"
  >
    <span>──── drop here ────</span>
  </DropIndicator>
);
```

### Props

| Prop | Type | Default | Description |
| --- | --- | --- | --- |
| `target` | `DropTarget` |  | The position it stands for. Inside a collection it shows only while the drag would drop there; outside one it always shows. |
| `className` | `string \| (values) => string` | `"h-[16px] bg-primary" \| "w-[8px] h-full bg-primary"` | Replaces the default utilities (a row between rows, a column between columns). |
| `style` | `CSSProperties \| (values) => CSSProperties` |  | Inline declarations. |
| `children` | `ReactNode \| (values) => ReactNode` |  | Content of the indicator. |

### Render props

| Name | Type | Description |
| --- | --- | --- |
| `isDropTarget` | `boolean` | The drag would drop here. |

### Data attributes

| Attribute | Description |
| --- | --- |
| `data-drop-target` | The drag would drop here. |

### Accessibility

- Role: group
- Accessible name: Insert before/after <item>, from the collection
- A collection announces each keyboard drop target through its live status as the arrow keys move between them.
