# Tooltip

<!-- Generated from tooltip.doc.tsx by scripts/docs/components.mjs. Do not edit by hand. -->

Group: Layout. To see it live, run `npm run showcase` and open **Tooltip**.

A short description anchored to its trigger, shown on hover or keyboard focus. It never takes pointer input.

## Example

```tsx
const Demo = () => (
  <TooltipTrigger>
    <Button>Save</Button>
    <Tooltip>Writes the file</Tooltip>
  </TooltipTrigger>
);
```

## Props

| Prop | Type | Default | Description |
| --- | --- | --- | --- |
| `id` | `string` |  | Element id. |
| `triggerRef` | `RefObject<DirectHandle \| null>` |  | The anchor; it needs an id. A TooltipTrigger provides it. |
| `placement` | `string` | `"top"` | Side of the trigger, as for Popover. |
| `offset` | `number` |  | Cells between trigger and tooltip. |
| `crossOffset` | `number` |  | Cells along the trigger's edge. |
| `shouldFlip` | `boolean` | `true` | Use the opposite side when it does not fit. |
| `containerPadding` | `number` |  | Cells kept free at each viewport edge. |
| `isOpen` | `boolean` |  | Controlled open state. |
| `defaultOpen` | `boolean` |  | Initial open state. |
| `onOpenChange` | `(isOpen: boolean) => void` |  | Called when it asks to open or close. |
| `className` | `string \| function` |  | Classes; a string replaces the defaults. |
| `style` | `CSSProperties \| function` |  | Inline style. |
| `children` | `ReactNode \| function` |  | The text. |
| `slot` | `string \| null` |  | Slot name for TooltipContext. |

## Render props

| Name | Type | Description |
| --- | --- | --- |
| `placement` | `string` | The side of the trigger, after flipping. |
| `isEntering` | `boolean` | Reserved for enter animations; always false. |
| `isExiting` | `boolean` | Reserved for exit animations; always false. |

## Data attributes

| Attribute | Description |
| --- | --- |
| `data-placement` | The side of the trigger. |

## Keyboard

| Key | Action |
| --- | --- |
| Escape | Hides the tooltip while its trigger is focused. |

## Accessibility

- Role: tooltip
- Accessible name: its text
- The trigger references the open tooltip through aria-describedby.
- pointerEvents is none: a tooltip never takes a press or hover.

## Anatomy

- `TooltipTrigger`: Connects a Button, ToggleButton or Link to the Tooltip beside it. Hover shows it after a delay, keyboard focus at once.

## TooltipTrigger

Connects a Button, ToggleButton or Link to the Tooltip beside it. Hover shows it after a delay, keyboard focus at once.

### Example

```tsx
const Demo = () => (
  <TooltipTrigger delay={300}>
    <Button>Save</Button>
    <Tooltip>Writes the file</Tooltip>
  </TooltipTrigger>
);
```

### Props

| Prop | Type | Default | Description |
| --- | --- | --- | --- |
| `delay` | `number` | `500` | Milliseconds of hover before it shows. Focus shows it at once. |
| `closeDelay` | `number` | `0` | Milliseconds before it hides after the pointer leaves. |
| `trigger` | `"hover" \| "focus"` | `"hover"` | focus ignores hover. |
| `isDisabled` | `boolean` | `false` | Never shows. |
| `shouldCloseOnPress` | `boolean` | `true` | Hide when the trigger is pressed. |
| `isOpen` | `boolean` |  | Controlled open state. |
| `defaultOpen` | `boolean` |  | Initial open state. |
| `onOpenChange` | `(isOpen: boolean) => void` |  | Called when it asks to open or close. |
| `children` | `ReactNode` |  | A trigger, then the Tooltip. |

### Keyboard

| Key | Action |
| --- | --- |
| Escape | Hides the tooltip. |

### Accessibility

- Role: tooltip
- Accessible name: the tooltip's text
- After one tooltip shows, the next shows at once until a short cooldown ends.
