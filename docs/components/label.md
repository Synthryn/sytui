# Label

<!-- Generated from label.doc.tsx by scripts/docs/components.mjs. Do not edit by hand. -->

Group: Forms. To see it live, run `npm run showcase` and open **Label**.

The visible name of a field. Inside a field it names the control through aria-labelledby, and pressing it focuses the control.

## Example

```tsx
const Demo = () => (
  <TextField>
    <Label>Email</Label>
    <Input placeholder="you@example.com" />
  </TextField>
);
```

## Props

| Prop | Type | Default | Description |
| --- | --- | --- | --- |
| `id` | `string` |  | Element id; a field sets it so the control can reference the label. |
| `slot` | `string \| null` |  | Names the slot of LabelContext to read; null opts out. |
| `onPointerDown` | `(event) => void` |  | Replaces the press-to-focus behaviour of a field. |
| `className` | `string \| (values) => string` | `"text-foreground"` | Replaces the default utilities. |
| `style` | `CSSProperties \| (values) => CSSProperties` |  | Inline declarations. |
| `children` | `ReactNode \| (values) => ReactNode` |  | The label text. |
| `ref` | `Ref<DirectHandle>` |  | The label's host element. |

## Accessibility

- Role: none (text)
- Accessible name: n/a
- The control it labels reports the label text as its accessible name.
- Pressing the label moves focus to the control without making the label a button.
