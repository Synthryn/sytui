# Dialog

<!-- Generated from dialog.doc.tsx by scripts/docs/components.mjs. Do not edit by hand. -->

Group: Layout. To see it live, run `npm run showcase` and open **Dialog**.

The content of a modal or popover: a dialog named by its title heading. A close-slot Button inside closes the overlay.

## Example

```tsx
const Demo = () => (
  <DialogTrigger>
    <Button>Discard</Button>
    <Modal>
      <Dialog>
        <Heading slot="title">Discard draft</Heading>
        <span>Unsaved changes will be lost.</span>
        <Button slot="close">Keep editing</Button>
      </Dialog>
    </Modal>
  </DialogTrigger>
);
```

## Props

| Prop | Type | Default | Description |
| --- | --- | --- | --- |
| `id` | `string` |  | Element id. |
| `role` | `"dialog" \| "alertdialog"` | `"dialog"` | alertdialog is for a dialog that needs an answer; it publishes as alertdialog. |
| `aria-label` | `string` |  | Names the dialog; without it a Heading slot="title" names it. |
| `aria-labelledby` | `string` |  | Id of the naming element. |
| `aria-describedby` | `string` |  | Id of the describing element. |
| `className` | `string \| function` |  | Classes; a string replaces the defaults. |
| `style` | `CSSProperties \| function` |  | Inline style. |
| `children` | `ReactNode \| function` |  | Content, or a function of { close }. |
| `slot` | `string \| null` |  | Slot name for DialogContext. |

## Render props

| Name | Type | Description |
| --- | --- | --- |
| `close` | `() => void` | Closes the overlay the dialog is in. |

## Keyboard

| Key | Action |
| --- | --- |
| Escape | Closes the overlay the dialog is in. |

## Accessibility

- Role: dialog
- Accessible name: aria-label, else the Heading slot="title"
- A dialog with nothing to tab to takes focus itself.
- In a Modal the dialog publishes modal; in a Popover it does not.
- Button slot="close" closes the overlay.

## Anatomy

- `DialogTrigger`: Connects a trigger Button to the Popover or Modal beside it. It owns the open state and returns focus to the trigger on close.
- `Modal`: The surface of a modal: holds a Dialog, centred in the viewport above an inert page. Used alone it makes its own overlay.
- `ModalOverlay`: The full-viewport layer of a modal: a backdrop and focus scope around a Modal. It sits above an inert page and returns focus to the invoker on close.

## DialogTrigger

Connects a trigger Button to the Popover or Modal beside it. It owns the open state and returns focus to the trigger on close.

### Example

```tsx
const Demo = () => (
  <DialogTrigger>
    <Button>Remove</Button>
    <Modal>
      <Dialog>
        <Heading slot="title">Delete file</Heading>
        <span>This cannot be undone.</span>
        <Button slot="close">Cancel</Button>
      </Dialog>
    </Modal>
  </DialogTrigger>
);
```

### Props

| Prop | Type | Default | Description |
| --- | --- | --- | --- |
| `isOpen` | `boolean` |  | Controlled open state. |
| `defaultOpen` | `boolean` |  | Initial open state. |
| `onOpenChange` | `(isOpen: boolean) => void` |  | Called when it asks to open or close. |
| `children` | `ReactNode` |  | A Button, then a Popover or Modal. |

### Keyboard

| Key | Action |
| --- | --- |
| Enter / Space | Toggles the overlay. |
| Escape | Closes an open popover from the trigger. |

### Accessibility

- Role: button
- Accessible name: the trigger's text
- States: expanded
- The trigger publishes aria-haspopup=dialog and expanded.

## Modal

The surface of a modal: holds a Dialog, centred in the viewport above an inert page. Used alone it makes its own overlay.

### Example

```tsx
const Demo = () => (
  <DialogTrigger>
    <Button>Invite</Button>
    <Modal isDismissable>
      <Dialog>
        <Heading slot="title">Invite teammate</Heading>
        <span>They get an email with a link to join.</span>
        <Button slot="close">Cancel</Button>
      </Dialog>
    </Modal>
  </DialogTrigger>
);
```

### Props

| Prop | Type | Default | Description |
| --- | --- | --- | --- |
| `className` | `string \| function` |  | Classes of the surface; a string replaces the defaults. |
| `style` | `CSSProperties \| function` |  | Inline style of the surface. |
| `children` | `ReactNode \| function` |  | The dialog. |
| `id` | `string` |  | Element id. |
| `isOpen` | `boolean` |  | Controlled open state. |
| `defaultOpen` | `boolean` |  | Initial open state. |
| `onOpenChange` | `(isOpen: boolean) => void` |  | Called when it asks to open or close. |
| `isDismissable` | `boolean` | `false` | A press on the backdrop closes it. Escape closes it either way. |
| `isKeyboardDismissDisabled` | `boolean` | `false` | Escape no longer closes it. |
| `invokerId` | `string` |  | The id of the element that opened it: focus returns there. A DialogTrigger provides it. |
| `slot` | `string \| null` |  | Slot name for ModalContext. |

### Render props

| Name | Type | Description |
| --- | --- | --- |
| `isEntering` | `boolean` | Reserved for enter animations; always false. |
| `isExiting` | `boolean` | Reserved for exit animations; always false. |

### Keyboard

| Key | Action |
| --- | --- |
| Escape | Closes the topmost modal. |
| Tab / Shift+Tab | Moves focus inside the modal; the page below is inert. |

### Accessibility

- Role: none
- Accessible name: the Dialog inside
- The overlay is on the modal layer: the page below takes neither presses nor focus.
- Modal does not publish a role; the Dialog inside is the dialog.

## ModalOverlay

The full-viewport layer of a modal: a backdrop and focus scope around a Modal. It sits above an inert page and returns focus to the invoker on close.

### Example

```tsx
const Demo = () => (
  <DialogTrigger>
    <Button>Sign out</Button>
    <ModalOverlay isDismissable>
      <Modal>
        <Dialog>
          <Heading slot="title">Sign out of this device</Heading>
          <span>You will need your password to sign in again.</span>
          <Button slot="close">Stay signed in</Button>
        </Dialog>
      </Modal>
    </ModalOverlay>
  </DialogTrigger>
);
```

### Props

| Prop | Type | Default | Description |
| --- | --- | --- | --- |
| `className` | `string \| function` |  | Classes of the overlay root; a string replaces the default, which centres the Modal and sizes the root to the viewport. |
| `style` | `CSSProperties \| function` |  | Inline style of the root. |
| `children` | `ReactNode \| function` |  | A Modal. |
| `id` | `string` |  | Element id. |
| `isOpen` | `boolean` |  | Controlled open state. |
| `defaultOpen` | `boolean` |  | Initial open state. |
| `onOpenChange` | `(isOpen: boolean) => void` |  | Called when it asks to open or close. |
| `isDismissable` | `boolean` | `false` | A press on the backdrop closes it. Escape closes it either way. |
| `isKeyboardDismissDisabled` | `boolean` | `false` | Escape no longer closes it. |
| `invokerId` | `string` |  | The id of the element that opened it: focus returns there. A DialogTrigger provides it. |
| `slot` | `string \| null` |  | Slot name for ModalContext. |

### Render props

| Name | Type | Description |
| --- | --- | --- |
| `isEntering` | `boolean` | Reserved for enter animations; always false. |
| `isExiting` | `boolean` | Reserved for exit animations; always false. |

### Keyboard

| Key | Action |
| --- | --- |
| Escape | Closes the topmost modal. |
| Tab / Shift+Tab | Moves focus inside the modal; the page below is inert. |

### Accessibility

- Role: none
- Accessible name: the Dialog inside
- The default class name centres the Modal on both axes of the viewport with items-center and justify-center.
- Presses on the page below are dropped; a press anywhere outside the Modal closes it with isDismissable.
