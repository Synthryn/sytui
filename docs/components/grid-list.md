# GridList

<!-- Generated from grid-list.doc.tsx by scripts/docs/components.mjs. Do not edit by hand. -->

Group: Selection. To see it live, run `npm run showcase` and open **GridList**.

A list of rows that can hold buttons and a selection checkbox. It is one Tab stop; Up and Down move between rows, Left and Right between a row and its controls.

## Example

```tsx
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
```

### Row actions

```tsx
const RowActions = () => (
  <GridList aria-label="Tasks" onAction={() => undefined}>
    <GridListItem id="write">Write</GridListItem>
    <GridListItem id="ship">Ship</GridListItem>
  </GridList>
);
```

### Empty

```tsx
const Empty = () => (
  <GridList aria-label="Results" renderEmptyState={() => "No results"}>
    {[]}
  </GridList>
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
| `onAction` | `(key: Key) => void` |  | Called when a row that has an action is pressed or Enter is pressed on it. |
| `autoFocus` | `boolean \| "first" \| "last"` |  | Focuses an item on mount: the first selected, else the first or last. |
| `shouldFocusWrap` | `boolean` | `false` | Arrowing past either end continues at the other. |
| `escapeKeyBehavior` | `"clearSelection" \| "none"` | `"clearSelection"` | What Escape does with a selection. |
| `disallowTypeAhead` | `boolean` | `false` | Typing does not move focus. |
| `disallowSelectAll` | `boolean` | `false` | Ctrl+A does not select every item. |
| `renderEmptyState` | `(values) => ReactNode` |  | What to show while there are no items. |
| `aria-label` | `string` |  | Names the list. |
| `aria-labelledby` | `string` |  | Id of the element naming the list. |
| `className` | `string \| (values) => string` |  | Replaces the default utilities. |
| `style` | `CSSProperties \| (values) => CSSProperties` |  | Inline declarations. |
| `children` | `ReactNode \| (item: T) => ReactNode` |  | GridListItems, or a function of each of `items`. |
| `ref` | `Ref<DirectHandle>` |  | The list's host element. |

## Render props

| Name | Type | Description |
| --- | --- | --- |
| `isEmpty` | `boolean` | The list has no items. |
| `isFocused` | `boolean` | Focus is on a row or inside one. |
| `isFocusWithin` | `boolean` | Focus is on a row or inside one. |

## Data attributes

| Attribute | Description |
| --- | --- |
| `data-empty` | Present while the list has no items. |
| `data-focused` | Present while a row or its content has focus. |
| `data-focus-within` | Present while a row or its content has focus. |

## Keyboard

| Key | Action |
| --- | --- |
| Tab | Moves focus into the list (one stop) and out of it. |
| ArrowDown / ArrowUp | Moves to the next or previous row. |
| ArrowRight / ArrowLeft | Moves from the row to its first control and between controls; back to the row from the first. Mirrored in right-to-left. |
| Home / End | Moves to the first or last row. |
| PageDown / PageUp | Moves one visible page. |
| Space | Selects or toggles the focused row. |
| Enter | Runs the action of the focused row, or selects it when it has none. |
| Shift+Arrow / Home / End | Extends the selection from the anchor (multiple). |
| Ctrl+A | Selects every row (multiple). |
| Escape | Clears the selection. |
| Typing | Moves focus to the next row whose text starts with what was typed. |

## Accessibility

- Role: grid
- Accessible name: aria-label
- States: disabled, selected, multiselectable
- Rows are `row` elements holding one `gridcell`; `aria-multiselectable` is set in multiple mode and published as `multiselectable`.
- Roving focus: one row is the Tab stop. Buttons and the selection checkbox inside rows are off the Tab walk and reached with Left and Right.
- A `Checkbox slot="selection"` in a row selects that row and is named "Select" plus the row's text.

## Anatomy

- `GridListItem`: One row of a GridList. Its id is the key; its content may hold buttons and a Checkbox with slot="selection".

## GridListItem

One row of a GridList. Its id is the key; its content may hold buttons and a Checkbox with slot="selection".

### Example

```tsx
const Demo = () => (
  <GridList aria-label="Tasks" selectionMode="single" defaultSelectedKeys={["write"]}>
    <GridListItem id="write" textValue="Write">
      Write
    </GridListItem>
    <GridListItem id="review" textValue="Review">
      <span>Review</span>
      <Button aria-label="Edit Review" variant="secondary">
        Edit
      </Button>
    </GridListItem>
    <GridListItem id="ship" textValue="Ship" isDisabled>
      Ship
    </GridListItem>
  </GridList>
);
```

#### Reached by Tab from another control

```tsx
const ReachedByTabFromAnotherControl = () => (
  <div className="flex flex-col gap-1">
    <Button>Before</Button>
    <GridList aria-label="Steps">
      <GridListItem id="one">One</GridListItem>
      <GridListItem id="two">Two</GridListItem>
    </GridList>
  </div>
);
```

### Props

| Prop | Type | Default | Description |
| --- | --- | --- | --- |
| `id` | `Key` |  | The row's key; unique in the list. |
| `textValue` | `string` |  | The text typeahead matches when the children are not a string. |
| `aria-label` | `string` |  | Names the row when it has no text. |
| `isDisabled` | `boolean` |  | Not focusable and not selectable. |
| `onAction` | `() => void` |  | Runs when the row is pressed or Enter is pressed on it. |
| `onHoverStart` | `(event: StateEvent) => void` |  | The pointer enters the row. |
| `onHoverEnd` | `(event: StateEvent) => void` |  | The pointer leaves the row. |
| `onHoverChange` | `(isHovering: boolean) => void` |  | Hover started or ended. |
| `className` | `string \| (values) => string` |  | Replaces the default utilities. |
| `style` | `CSSProperties \| (values) => CSSProperties` |  | Inline declarations. |
| `children` | `ReactNode \| (values) => ReactNode` |  | The row's content. |

### Render props

| Name | Type | Description |
| --- | --- | --- |
| `isHovered` | `boolean` | The pointer is over the row. |
| `isPressed` | `boolean` | A mouse button is held on the row. |
| `isSelected` | `boolean` | The row is selected. |
| `isFocused` | `boolean` | The row has focus. |
| `isFocusVisible` | `boolean` | The row has focus from the keyboard. |
| `isDisabled` | `boolean` | The row is disabled. |
| `selectionMode` | `"none" \| "single" \| "multiple"` | The list's selection mode. |
| `selectionBehavior` | `"toggle" \| "replace"` | The list's selection behavior. |
| `allowsSelection` | `boolean` | A press can select the row. |
| `hasAction` | `boolean` | A press or Enter runs an action. |

### Data attributes

| Attribute | Description |
| --- | --- |
| `data-hovered` | Present while the pointer is over the row. |
| `data-pressed` | Present while a mouse button is held on the row. |
| `data-selected` | Present while the row is selected. |
| `data-focused` | Present while the row has focus. |
| `data-focus-visible` | Present while the row has focus from the keyboard. |
| `data-disabled` | Present while the row is disabled. |

### Keyboard

| Key | Action |
| --- | --- |
| Space | Selects or toggles the row. |
| Enter | Runs the row's action, or selects it when it has none. |

### Accessibility

- Role: row
- Accessible name: text content or aria-label
- States: disabled, selected
- Its content is wrapped in one `gridcell`.
- Buttons inside the row are off the Tab walk; Left and Right from the row reach them.
