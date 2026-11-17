# Keyboard

<!-- Generated from keyboard.doc.tsx by scripts/docs/components.mjs. Do not edit by hand. -->

Group: Typography. To see it live, run `npm run showcase` and open **Keyboard**.

A key legend such as Ctrl+K, drawn as a keycap. KeyboardContext lets a parent supply its props.

## Example

```tsx
const Demo = () => <Keyboard>Ctrl+K</Keyboard>;
```

## Props

| Prop | Type | Default | Description |
| --- | --- | --- | --- |
| `id` | `string` |  | Element id. |
| `slot` | `string \| null` |  | Names the slot of KeyboardContext to read; null opts out. |
| `className` | `string \| (values) => string` | `"bg-secondary text-secondary-foreground font-bold rounded-md px-2 w-fit"` | Replaces the default utilities. |
| `style` | `CSSProperties \| (values) => CSSProperties` |  | Inline declarations. |
| `children` | `ReactNode \| (values) => ReactNode` |  | The key text. |
| `ref` | `Ref<DirectHandle>` |  | The keycap's host element. |

## Accessibility

- Role: none (text)
- Accessible name: n/a
- Publishes nothing to accessibility.
