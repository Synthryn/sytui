# Separator

<!-- Generated from separator.doc.tsx by scripts/docs/components.mjs. Do not edit by hand. -->

Group: Layout. To see it live, run `npm run showcase` and open **Separator**.

A rule between groups of content, horizontal or vertical.

## Example

```tsx
const Demo = () => (
  <div className="flex flex-col gap-1">
    <span>Above</span>
    <Separator aria-label="Section break" />
    <span>Below</span>
  </div>
);
```

### Vertical

```tsx
const VerticalExample = () => (
  <div className="flex flex-row items-center gap-2 h-8">
    <span>Left</span>
    <Separator orientation="vertical" />
    <span>Right</span>
  </div>
);
```

## Props

| Prop | Type | Default | Description |
| --- | --- | --- | --- |
| `id` | `string` |  | Element id. |
| `orientation` | `"horizontal" \| "vertical"` | `"horizontal"` | Direction of the rule. |
| `aria-label` | `string` |  | Gives the separator an accessible name; without it nothing is published. |
| `slot` | `string \| null` |  | Names the slot of SeparatorContext to read. |
| `className` | `string \| (values) => string` | `"w-full border-t border-border" \| "h-full border-l border-border"` | Replaces the default utilities. |
| `style` | `CSSProperties \| (values) => CSSProperties` |  | Inline declarations. |
| `ref` | `Ref<DirectHandle>` |  | The separator's host element. |

## Render props

| Name | Type | Description |
| --- | --- | --- |
| `orientation` | `"horizontal" \| "vertical"` | The resolved orientation. |

## Data attributes

| Attribute | Description |
| --- | --- |
| `data-orientation` | horizontal or vertical. |

## Accessibility

- Role: separator
- Accessible name: aria-label (optional)
- An unnamed separator is decorative and publishes nothing to the accessibility tree.
