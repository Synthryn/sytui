# Sheet

<!-- Generated from sheet.doc.tsx by scripts/docs/components.mjs. Do not edit by hand. -->

Group: Layout. To see it live, run `npm run showcase` and open **Sheet**.

A modal panel docked to one edge of the viewport. It opens from a DialogTrigger and closes on Escape or a press beside it.

## Example

```tsx
const Demo = () => (
  <DialogTrigger>
    <Button>Settings</Button>
    <Sheet side="right" isDismissable>
      <Dialog>
        <Heading slot="title">Display settings</Heading>
        <span>Choose a density and a color theme.</span>
        <Button slot="close">Done</Button>
      </Dialog>
    </Sheet>
  </DialogTrigger>
);
```

## Props

| Prop | Type | Default | Description |
| --- | --- | --- | --- |
| `side` | `"left" \| "right" \| "top" \| "bottom"` | `"right"` | The edge the panel is docked to. |
| `className` | `string \| function` |  | Classes of the panel; the edge-spanning size stays. |
| `style` | `CSSProperties \| function` |  | Inline style of the panel. |
| `children` | `ReactNode \| function` |  | The dialog. |
| `id` | `string` |  | Element id. |
| `isOpen` | `boolean` |  | Controlled open state. |
| `defaultOpen` | `boolean` |  | Initial open state. |
| `onOpenChange` | `(isOpen: boolean) => void` |  | Called when it asks to open or close. |
| `isDismissable` | `boolean` | `false` | A press beside the panel closes it. |
| `isKeyboardDismissDisabled` | `boolean` | `false` | Escape no longer closes it. |
| `invokerId` | `string` |  | The id of the element that opened it. |

## Render props

| Name | Type | Description |
| --- | --- | --- |
| `side` | `string` | The docked edge. |
| `isEntering` | `boolean` | Reserved for enter animations; always false. |
| `isExiting` | `boolean` | Reserved for exit animations; always false. |

## Data attributes

| Attribute | Description |
| --- | --- |
| `data-side` | The docked edge. |

## Keyboard

| Key | Action |
| --- | --- |
| Escape | Closes the topmost modal. |
| Tab / Shift+Tab | Moves focus inside the modal; the page below is inert. |

## Accessibility

- Role: none
- Accessible name: the Dialog inside
- A Sheet is a modal: the page below is inert.
- The default panel is half the viewport deep; slide animation arrives with the motion work.
