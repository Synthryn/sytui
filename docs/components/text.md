# Text

<!-- Generated from text.doc.tsx by scripts/docs/components.mjs. Do not edit by hand. -->

Group: Typography. To see it live, run `npm run showcase` and open **Text**.

Themed text. In a field, slot="description" describes the control through aria-describedby.

## Example

```tsx
const Demo = () => <Text>Plain themed text</Text>;
```

### Description slot

```tsx
const DescriptionSlot = () => (
  <Text slot="description">Shown muted when a field provides the slot</Text>
);
```

## Props

| Prop | Type | Default | Description |
| --- | --- | --- | --- |
| `id` | `string` |  | Element id. |
| `slot` | `string \| null` |  | "description" and "errorMessage" are filled by the enclosing field. |
| `className` | `string \| (values) => string` | `"text-foreground"` | Replaces the default utilities. |
| `style` | `CSSProperties \| (values) => CSSProperties` |  | Inline declarations. |
| `children` | `ReactNode \| (values) => ReactNode` |  | The text. |
| `ref` | `Ref<DirectHandle>` |  | The text's host element. |

## Accessibility

- Role: none (text)
- Accessible name: n/a
- A description slot is exposed as the control's accessible description, not as a node of its own.
