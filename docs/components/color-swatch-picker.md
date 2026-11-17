# ColorSwatchPicker

<!-- Generated from color-swatch-picker.doc.tsx by scripts/docs/components.mjs. Do not edit by hand. -->

Group: Color. To see it live, run `npm run showcase` and open **ColorSwatchPicker**.

A single choice among colour swatches. One Tab stop; the arrow keys move focus between swatches, and Enter, Space or a click picks one.

## Example

```tsx
const Demo = () => (
  <ColorSwatchPicker aria-label="Accent" defaultValue="#30a46c">
    <ColorSwatchPickerItem color="#e5484d" />
    <ColorSwatchPickerItem color="#f5a524" />
    <ColorSwatchPickerItem color="#30a46c" />
    <ColorSwatchPickerItem color="#3b82f6" />
    <ColorSwatchPickerItem color="#8e4ec6" />
  </ColorSwatchPicker>
);
```

### Stack

```tsx
const StackExample = () => (
  <ColorSwatchPicker aria-label="Accent" defaultValue="#30a46c" layout="stack">
    {PALETTE.map((color) => (
      <ColorSwatchPickerItem key={color} color={color} />
    ))}
  </ColorSwatchPicker>
);
```

### Disabled

```tsx
const DisabledExample = () => (
  <ColorSwatchPicker aria-label="Accent" defaultValue="#30a46c" isDisabled>
    {PALETTE.map((color) => (
      <ColorSwatchPickerItem key={color} color={color} />
    ))}
  </ColorSwatchPicker>
);
```

## Props

| Prop | Type | Default | Description |
| --- | --- | --- | --- |
| `value` | `string \| Color` |  | The controlled colour. |
| `defaultValue` | `string \| Color` |  | The initial colour when uncontrolled; without it nothing is picked. |
| `onChange` | `(color: Color) => void` |  | Called with the colour of the swatch that was chosen. |
| `layout` | `"grid" \| "stack"` | `"grid"` | A grid wraps the swatches onto rows; a stack keeps them on one row. |
| `isDisabled` | `boolean` | `false` | Disables every swatch. |
| `aria-label` | `string` |  | Names the list; give it one. |
| `aria-labelledby` | `string` |  | Id of the element naming the list. |
| `slot` | `string \| null` |  | Names the slot of ColorSwatchPickerContext to read. |
| `id` | `string` |  | Element id. |
| `className` | `string \| (values) => string` | `"flex flex-row flex-wrap"` | Replaces the default utilities. |
| `style` | `CSSProperties \| (values) => CSSProperties` |  | Inline declarations. |
| `children` | `ReactNode \| (values) => ReactNode` |  | ColorSwatchPickerItems, each with the `color` it picks. |
| `ref` | `Ref<DirectHandle>` |  | The list's host element. |

## Render props

| Name | Type | Description |
| --- | --- | --- |
| `layout` | `"grid" \| "stack"` | The layout in use. |
| `isDisabled` | `boolean` | The picker is disabled. |

## Data attributes

| Attribute | Description |
| --- | --- |
| `data-disabled` | Present while disabled. |

## Keyboard

| Key | Action |
| --- | --- |
| Tab | Moves to the picked swatch, or the last focused one. |
| ArrowRight / ArrowDown | Focuses the next swatch, wrapping. |
| ArrowLeft / ArrowUp | Focuses the previous swatch, wrapping. |
| ArrowLeft / ArrowRight | Swap places in a right-to-left locale. |
| Home / End | Focuses the first or last swatch. |
| Enter / Space | Picks the focused swatch. |

## Accessibility

- Role: listbox
- Accessible name: aria-label or aria-labelledby
- States: disabled, selected
- Each swatch is an option named by its colour, such as `vibrant red`, after its own aria-label when it has one.
- The picked swatch shows a dot and a keyboard-focused one a ring in the focus colour.
