# Toolbar

<!-- Generated from toolbar.doc.tsx by scripts/docs/components.mjs. Do not edit by hand. -->

Group: Actions. To see it live, run `npm run showcase` and open **Toolbar**.

Groups controls into one toolbar. The arrow keys of its orientation move focus between them, and Tab leaves it.

## Example

```tsx
const Demo = () => (
  <Toolbar aria-label="Text tools">
    <ToggleButton>Bold</ToggleButton>
    <ToggleButton>Italic</ToggleButton>
    <Button size="sm" variant="secondary">
      Copy
    </Button>
  </Toolbar>
);
```

### Vertical

```tsx
const Vertical = () => (
  <Toolbar aria-label="Tools" orientation="vertical">
    <Button size="sm" variant="secondary">
      Cut
    </Button>
    <Button size="sm" variant="secondary">
      Paste
    </Button>
  </Toolbar>
);
```

## Props

| Prop | Type | Default | Description |
| --- | --- | --- | --- |
| `id` | `string` |  | Element id. |
| `orientation` | `"horizontal" \| "vertical"` | `"horizontal"` | Lays the controls out and picks the arrow keys: Left and Right, or Up and Down. |
| `aria-label` | `string` |  | Names the toolbar; without it the text of its controls names it. |
| `aria-labelledby` | `string` |  | Id of the element naming the toolbar. |
| `slot` | `string \| null` |  | Names the slot of ToolbarContext to read. |
| `className` | `string \| (values) => string` |  | Replaces the default utilities. |
| `style` | `CSSProperties \| (values) => CSSProperties` |  | Inline declarations. |
| `children` | `ReactNode \| (values) => ReactNode` |  | The toolbar's controls. |
| `ref` | `Ref<DirectHandle>` |  | The toolbar's host element. |

## Render props

| Name | Type | Description |
| --- | --- | --- |
| `orientation` | `"horizontal" \| "vertical"` | The layout axis. |

## Data attributes

| Attribute | Description |
| --- | --- |
| `data-orientation` | The layout axis, horizontal or vertical. |

## Keyboard

| Key | Action |
| --- | --- |
| ArrowRight / ArrowLeft | Moves focus to the next or previous control, wrapping (horizontal). |
| ArrowDown / ArrowUp | Moves focus to the next or previous control, wrapping (vertical). |
| Tab | Leaves the toolbar; Shift+Tab leaves it backwards. Tab back in returns to the control that was focused. |

## Accessibility

- Role: toolbar
- Accessible name: aria-label
- States: orientation
- A toolbar with neither aria-label nor text is not published.
- Arrow keys in a text field stay with the caret.
- The toolbar publishes its `orientation` (horizontal by default).
