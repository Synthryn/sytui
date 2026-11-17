# TagGroup

<!-- Generated from tag-group.doc.tsx by scripts/docs/components.mjs. Do not edit by hand. -->

Group: Selection. To see it live, run `npm run showcase` and open **TagGroup**.

A labelled group of tags that can be selected and removed. The tags are one Tab stop and wrap onto lines; the arrow keys move between them.

## Example

```tsx
const Demo = () => (
  <TagGroup selectionMode="multiple" defaultSelectedKeys={["news"]}>
    <Label>Topics</Label>
    <TagList>
      <Tag id="news">News</Tag>
      <Tag id="travel">Travel</Tag>
      <Tag id="gaming">Gaming</Tag>
    </TagList>
    <Text slot="description">Pick what you follow</Text>
  </TagGroup>
);
```

### Removable

```tsx
const Removable = () => (
  <TagGroup aria-label="Recipients" onRemove={() => undefined}>
    <TagList>
      <Tag id="ada" textValue="Ada">
        Ada <Button slot="remove">×</Button>
      </Tag>
      <Tag id="grace" textValue="Grace">
        Grace <Button slot="remove">×</Button>
      </Tag>
    </TagList>
  </TagGroup>
);
```

### Empty

```tsx
const Empty = () => (
  <TagGroup aria-label="Filters">
    <TagList renderEmptyState={() => "No filters"} children={[]} />
  </TagGroup>
);
```

## Props

| Prop | Type | Default | Description |
| --- | --- | --- | --- |
| `id` | `string` |  | Element id. |
| `selectionMode` | `"none" \| "single" \| "multiple"` | `"none"` | How many items can be selected. |
| `selectionBehavior` | `"toggle" \| "replace"` | `"toggle"` | Toggle: a press adds or removes an item. Replace: a press selects only that item, Shift extends, Ctrl toggles. |
| `selectedKeys` | `"all" \| Iterable<Key>` |  | The selected keys (controlled). |
| `defaultSelectedKeys` | `"all" \| Iterable<Key>` |  | The initially selected keys (uncontrolled). |
| `onSelectionChange` | `(keys: Selection) => void` |  | Called with the new set of keys, or "all". |
| `disabledKeys` | `Iterable<Key>` |  | Items that cannot be focused or selected. |
| `disabledBehavior` | `"all" \| "selection"` | `"all"` | `selection` keeps disabled items focusable and only blocks selecting them. |
| `disallowEmptySelection` | `boolean` | `false` | The last selected item cannot be deselected. |
| `onRemove` | `(keys: Set<Key>) => void` |  | Called to remove tags: Backspace or Delete on a tag (every selected tag when it is selected) or its remove button. Without it tags cannot be removed. |
| `autoFocus` | `boolean \| "first" \| "last"` |  | Focuses an item on mount: the first selected, else the first or last. |
| `shouldFocusWrap` | `boolean` | `false` | Arrowing past either end continues at the other. |
| `escapeKeyBehavior` | `"clearSelection" \| "none"` | `"clearSelection"` | What Escape does with a selection. |
| `disallowTypeAhead` | `boolean` | `false` | Typing does not move focus. |
| `disallowSelectAll` | `boolean` | `false` | Ctrl+A does not select every item. |
| `aria-label` | `string` |  | Names the group when there is no Label. |
| `aria-labelledby` | `string` |  | Id of the element naming the group. |
| `aria-describedby` | `string` |  | Id of an element describing the group. |
| `className` | `string \| (values) => string` |  | Replaces the default utilities. |
| `style` | `CSSProperties \| (values) => CSSProperties` |  | Inline declarations. |
| `children` | `ReactNode \| (values) => ReactNode` |  | A Label, a TagList and an optional description Text. |
| `ref` | `Ref<DirectHandle>` |  | The group's host element. |

## Keyboard

| Key | Action |
| --- | --- |
| Tab | Moves focus into the tags (one stop) and out of them. |
| ArrowRight / ArrowLeft | Moves to the next or previous tag; mirrored in right-to-left. |
| ArrowDown / ArrowUp | Moves to a tag on the next or previous line. |
| Home / End | Moves to the first or last tag. |
| Space | Selects or toggles the focused tag. |
| Backspace / Delete | Removes the focused tag, or every selected tag. |
| Escape | Clears the selection. |

## Accessibility

- Role: grid
- Accessible name: Label or aria-label
- States: disabled, selected
- The Label and description name and describe the `grid` of tags; each tag is a `row` with one `gridcell`.
- Roving focus: one tag is the Tab stop; remove buttons are off the Tab walk.

## Anatomy

- `TagList`: The tags of a TagGroup: static Tags, or items with a function child. The tags wrap onto further lines, mirrored in right-to-left.
- `Tag`: One tag of a TagList. Its id is the key; a Button with slot="remove" in its content removes it through the group's onRemove.

## TagList

The tags of a TagGroup: static Tags, or items with a function child. The tags wrap onto further lines, mirrored in right-to-left.

### Example

```tsx
const Demo = () => (
  <TagGroup aria-label="Colors" selectionMode="single">
    <TagList<{ id: string }>
      items={[{ id: "red" }, { id: "green" }, { id: "blue" }]}
      children={(item) => <Tag id={item.id}>{item.id}</Tag>}
    />
  </TagGroup>
);
```

#### Empty

```tsx
const Empty = () => (
  <TagGroup aria-label="Filters">
    <TagList renderEmptyState={() => "No filters"} children={[]} />
  </TagGroup>
);
```

### Props

| Prop | Type | Default | Description |
| --- | --- | --- | --- |
| `items` | `Iterable<T>` |  | The objects `children` renders as tags, when `children` is a function. |
| `dependencies` | `readonly unknown[]` |  | Values the tag function reads besides the item; a change rebuilds every tag. |
| `renderEmptyState` | `(values) => ReactNode` |  | What to show while there are no tags. |
| `className` | `string \| (values) => string` |  | Replaces the default utilities. |
| `style` | `CSSProperties \| (values) => CSSProperties` |  | Inline declarations. |
| `children` | `ReactNode \| (item: T) => ReactNode` |  | Tags, or a function of each of `items`. |

### Render props

| Name | Type | Description |
| --- | --- | --- |
| `isEmpty` | `boolean` | The list has no tags. |
| `isFocused` | `boolean` | Focus is on one of the tags. |
| `isFocusWithin` | `boolean` | Focus is on one of the tags. |

### Data attributes

| Attribute | Description |
| --- | --- |
| `data-empty` | Present while the list has no tags. |
| `data-focused` | Present while a tag has focus. |
| `data-focus-within` | Present while a tag has focus. |

### Keyboard

| Key | Action |
| --- | --- |
| Tab | Moves focus into the tags (one stop) and out of them. |
| Arrow keys | Move between tags; Left and Right mirror in right-to-left. |
| Backspace / Delete | Removes the focused tag, or every selected tag. |

### Accessibility

- Role: grid
- Accessible name: the TagGroup's Label or aria-label
- A TagList outside a TagGroup throws.

## Tag

One tag of a TagList. Its id is the key; a Button with slot="remove" in its content removes it through the group's onRemove.

### Example

```tsx
const Demo = () => (
  <TagGroup
    aria-label="Languages"
    selectionMode="multiple"
    defaultSelectedKeys={["ts"]}
    disabledKeys={["go"]}
    onRemove={() => undefined}
  >
    <TagList className="flex flex-col gap-1">
      <Tag id="ts" textValue="TypeScript">
        TypeScript
      </Tag>
      <Tag id="rust" textValue="Rust">
        Rust<Button slot="remove">x</Button>
      </Tag>
      <Tag id="go" textValue="Go">
        Go
      </Tag>
    </TagList>
  </TagGroup>
);
```

#### Reached by Tab from another control

```tsx
const ReachedByTabFromAnotherControl = () => (
  <div className="flex flex-col gap-1">
    <Button>Before</Button>
    <TagGroup aria-label="Steps">
      <TagList>
        <Tag id="one">One</Tag>
        <Tag id="two">Two</Tag>
      </TagList>
    </TagGroup>
  </div>
);
```

### Props

| Prop | Type | Default | Description |
| --- | --- | --- | --- |
| `id` | `Key` |  | The tag's key; unique in the list. |
| `textValue` | `string` |  | The text typeahead matches when the children are not a string. |
| `aria-label` | `string` |  | Names the tag when it has no text. |
| `isDisabled` | `boolean` |  | Not focusable and not selectable. |
| `onAction` | `() => void` |  | Runs when the tag is pressed or Enter is pressed on it. |
| `onHoverStart` | `(event: StateEvent) => void` |  | The pointer enters the tag. |
| `onHoverEnd` | `(event: StateEvent) => void` |  | The pointer leaves the tag. |
| `onHoverChange` | `(isHovering: boolean) => void` |  | Hover started or ended. |
| `className` | `string \| (values) => string` |  | Replaces the default utilities. |
| `style` | `CSSProperties \| (values) => CSSProperties` |  | Inline declarations. |
| `children` | `ReactNode \| (values) => ReactNode` |  | The tag's content. |

### Render props

| Name | Type | Description |
| --- | --- | --- |
| `isHovered` | `boolean` | The pointer is over the tag. |
| `isPressed` | `boolean` | A mouse button is held on the tag. |
| `isSelected` | `boolean` | The tag is selected. |
| `isFocused` | `boolean` | The tag has focus. |
| `isFocusVisible` | `boolean` | The tag has focus from the keyboard. |
| `isDisabled` | `boolean` | The tag is disabled. |
| `selectionMode` | `"none" \| "single" \| "multiple"` | The list's selection mode. |
| `selectionBehavior` | `"toggle" \| "replace"` | The list's selection behavior. |
| `allowsSelection` | `boolean` | A press can select the tag. |
| `hasAction` | `boolean` | A press or Enter runs an action. |

### Data attributes

| Attribute | Description |
| --- | --- |
| `data-hovered` | Present while the pointer is over the tag. |
| `data-pressed` | Present while a mouse button is held on the tag. |
| `data-selected` | Present while the tag is selected. |
| `data-focused` | Present while the tag has focus. |
| `data-focus-visible` | Present while the tag has focus from the keyboard. |
| `data-disabled` | Present while the tag is disabled. |

### Keyboard

| Key | Action |
| --- | --- |
| Space | Selects or toggles the tag. |
| Backspace / Delete | Removes the tag, or every selected tag, when the group has onRemove. |

### Accessibility

- Role: row
- Accessible name: text content or aria-label
- States: disabled, selected
- The remove button is named "Remove" plus the tag's text and is off the Tab walk.
- After a removal focus moves to the tag that takes its place.
