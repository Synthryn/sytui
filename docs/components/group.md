# Group

<!-- Generated from group.doc.tsx by scripts/docs/components.mjs. Do not edit by hand. -->

Group: Layout. To see it live, run `npm run showcase` and open **Group**.

Lays out related controls as one group and exposes hover and focus-within for styling.

## Example

```tsx
const Demo = () => (
  <Group aria-label="Toolbar" className="flex gap-1 data-[focus-within]:bg-muted">
    <Button size="sm" variant="quiet">
      Bold
    </Button>
    <Button size="sm" variant="quiet">
      Italic
    </Button>
  </Group>
);
```

### Disabled and invalid

```tsx
const DisabledAndInvalid = () => (
  <div className="flex flex-col gap-1">
    <Group
      aria-label="Address"
      isDisabled
      className="flex gap-1 px-2 rounded-lg bg-muted text-muted-foreground"
    >
      <span>Disabled: Street, 12 Elm</span>
    </Group>
    <Group
      aria-label="Postcode"
      isInvalid
      className="flex gap-1 px-2 rounded-lg bg-muted data-[invalid]:bg-destructive data-[invalid]:text-destructive-foreground"
    >
      <span>Invalid: 9021</span>
    </Group>
  </div>
);
```

## Props

| Prop | Type | Default | Description |
| --- | --- | --- | --- |
| `id` | `string` |  | Element id. |
| `isDisabled` | `boolean` | `false` | Disables hover tracking and publishes the disabled state. |
| `isInvalid` | `boolean` | `false` | Marks the group invalid for styling. |
| `size` | `"sm" \| "md" \| "lg"` | `"md"` | Inside a field the group draws the field's box: medium is three rows tall, large five, small one. The input and the buttons in the group take the same size. |
| `aria-label` | `string` |  | Names the group; without it the text of its content names it. |
| `aria-labelledby` | `string` |  | Id of the element naming the group. |
| `slot` | `string \| null` |  | Names the slot of GroupContext to read. |
| `className` | `string \| (values) => string` | `"flex"; inside a field, the field's rounded box` | Replaces the default utilities; the input inside then draws its own box. |
| `style` | `CSSProperties \| (values) => CSSProperties` |  | Inline declarations. |
| `children` | `ReactNode \| (values) => ReactNode` |  | The grouped controls. |
| `ref` | `Ref<DirectHandle>` |  | The group's host element. |

## Render props

| Name | Type | Description |
| --- | --- | --- |
| `isHovered` | `boolean` | The pointer is over the group. |
| `isFocusWithin` | `boolean` | A descendant holds focus. |
| `isDisabled` | `boolean` | The group is disabled. |
| `isInvalid` | `boolean` | The group is invalid. |

## Data attributes

| Attribute | Description |
| --- | --- |
| `data-hovered` | Present while the pointer is over the group. |
| `data-focus-within` | Present while a descendant holds focus. |
| `data-disabled` | Present while disabled. |
| `data-invalid` | Present while invalid. |

## Accessibility

- Role: group
- Accessible name: aria-label
- States: disabled
- Named by aria-label, else by its text; a group with neither is not published.
