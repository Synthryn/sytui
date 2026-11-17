# Popover

<!-- Generated from popover.doc.tsx by scripts/docs/components.mjs. Do not edit by hand. -->

Group: Layout. To see it live, run `npm run showcase` and open **Popover**.

An overlay anchored to a trigger that flips at the viewport edge and dismisses on Escape or a press outside. Focus moves into it, stays inside, and returns to the trigger on close.

## Example

```tsx
const Demo = () => (
  <DialogTrigger>
    <Button>Details</Button>
    <Popover placement="bottom start">
      <OverlayArrow />
      <span className="px-1">Opens beside its trigger</span>
    </Popover>
  </DialogTrigger>
);
```

### Beside the trigger

```tsx
const Beside = () => (
  <DialogTrigger>
    <Button variant="secondary">Open to the side</Button>
    <Popover placement="end" offset={1} trigger="Open to the side">
      <span className="px-1">Placed to the right of the button</span>
    </Popover>
  </DialogTrigger>
);
```

## Props

| Prop | Type | Default | Description |
| --- | --- | --- | --- |
| `id` | `string` |  | Element id. |
| `triggerRef` | `RefObject<DirectHandle \| null>` |  | The element the popover is anchored to; it needs an id. A DialogTrigger provides it. |
| `trigger` | `string` |  | Names the kind of trigger in data-trigger. |
| `placement` | `string` | `"bottom"` | top, bottom, left, right, start or end, optionally followed by " start" or " end". start and end follow the locale direction. |
| `offset` | `number` | `0` | Cells between trigger and popover. |
| `crossOffset` | `number` | `0` | Cells the popover moves along the trigger's edge. |
| `shouldFlip` | `boolean` | `true` | Use the opposite side when the preferred one does not fit. |
| `containerPadding` | `number` | `0` | Cells kept free at each viewport edge. |
| `isOpen` | `boolean` |  | Controlled open state. |
| `defaultOpen` | `boolean` |  | Initial open state. |
| `onOpenChange` | `(isOpen: boolean) => void` |  | Called when the popover asks to open or close. |
| `isNonModal` | `boolean` | `false` | Keeps focus where it is and lets presses outside through; only Escape from inside closes it. |
| `isKeyboardDismissDisabled` | `boolean` | `false` | Escape no longer closes the popover. |
| `aria-label` | `string` |  | The popover's name. |
| `aria-labelledby` | `string` |  | Id of the element that names it. |
| `slot` | `string \| null` |  | Slot name in PopoverContext. |
| `ref` | `Ref<DirectHandle>` |  | The popover's overlay element. |

## Render props

| Name | Type | Description |
| --- | --- | --- |
| `placement` | `"top" \| "bottom" \| "left" \| "right"` | The side of the trigger the popover is on, after flipping. |
| `isEntering` | `boolean` | Always false: reserved for animation. |
| `isExiting` | `boolean` | Always false: reserved for animation. |

## Data attributes

| Attribute | Description |
| --- | --- |
| `data-placement` | The side of the trigger the popover is on: top, bottom, left or right. |
| `data-trigger` | The trigger kind, as set by the trigger prop. |

## Keyboard

| Key | Action |
| --- | --- |
| Escape | Closes the popover; with nested popovers only the innermost closes. |
| Tab / Shift+Tab | Moves focus inside the popover, wrapping at both ends. |
| Click outside | Closes the popover; the press does not reach what is underneath. |

## Accessibility

- Role: group
- Accessible name: aria-label
- A press on the trigger while the popover is open closes it and does not reopen it.
- The trigger does not publish aria-expanded; the popover is a group, not a dialog.
- OverlayArrow assumes the one-cell border of the default class and draws on it.
