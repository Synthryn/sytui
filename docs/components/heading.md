# Heading

<!-- Generated from heading.doc.tsx by scripts/docs/components.mjs. Do not edit by hand. -->

Group: Typography. To see it live, run `npm run showcase` and open **Heading**.

A heading-role text whose props a parent such as a dialog can supply through HeadingContext.

## Example

```tsx
const Demo = () => <Heading level={2}>Account settings</Heading>;
```

## Props

| Prop | Type | Default | Description |
| --- | --- | --- | --- |
| `id` | `string` |  | Element id. |
| `level` | `1 \| 2 \| 3 \| 4 \| 5 \| 6` | `3` | Heading level, published as aria-level. |
| `slot` | `string \| null` |  | Names the slot of HeadingContext to read; null opts out. |
| `className` | `string \| (values) => string` | `"text-foreground font-bold"` | Replaces the default utilities. |
| `style` | `CSSProperties \| (values) => CSSProperties` |  | Inline declarations. |
| `children` | `ReactNode \| (values) => ReactNode` |  | The heading text. |
| `ref` | `Ref<DirectHandle>` |  | The heading's host element. |

## Accessibility

- Role: heading
- Accessible name: its text
- The level has no accessibility field in the contract; it is carried as aria-level for style evidence.
