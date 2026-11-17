# Toast

<!-- Generated from toast.doc.tsx by scripts/docs/components.mjs. Do not edit by hand. -->

Group: Status. To see it live, run `npm run showcase` and open **Toast**.

One notification in a ToastRegion: an alert named by its title text. A close-slot Button inside dismisses it.

## Example

```tsx
const queue = new ToastQueue<{ title: string; body: string }>();
queue.add({ title: "Changes saved", body: "Your profile was updated." });

const Item = ({ toast }: { toast: QueuedToast<{ title: string; body: string }> }) => (
  <Toast<{ title: string; body: string }> toast={toast}>
    <ToastContent>
      <Text slot="title">{toast.content.title}</Text>
      <Text slot="description">{toast.content.body}</Text>
    </ToastContent>
    <Button slot="close">x</Button>
  </Toast>
);

const Demo = () => (
  <div className="flex flex-row items-start w-full min-w-[48ch] h-[64px]">
    <Button
      onPress={() => void queue.add({ title: "Changes saved", body: "Your profile was updated." })}
    >
      Save
    </Button>
    <ToastRegion<{ title: string; body: string }> queue={queue}>{Item}</ToastRegion>
  </div>
);
```

## Props

| Prop | Type | Default | Description |
| --- | --- | --- | --- |
| `id` | `string` |  | Element id. |
| `toast` | `QueuedToast<Content>` |  | The queued toast to render. |
| `aria-label` | `string` |  | Names the toast instead of its title. |
| `className` | `string \| function` |  | Classes; a string replaces the defaults. |
| `style` | `CSSProperties \| function` |  | Inline style. |
| `children` | `ReactNode \| function` |  | ToastContent and a close button. |
| `slot` | `string \| null` |  | Slot name for ToastContext. |

## Render props

| Name | Type | Description |
| --- | --- | --- |
| `toast` | `QueuedToast` | The toast being rendered. |

## Keyboard

| Key | Action |
| --- | --- |
| Enter / Space | Presses the focused close button. |

## Accessibility

- Role: alert
- Accessible name: Text slot="title"
- Described by Text slot="description"; published as a polite live region.

## Anatomy

- `ToastRegion`: The stack of a queue's visible toasts, on the system layer above any modal and pinned bottom-right. Pointer hover or keyboard focus inside holds the timeouts.

## ToastRegion

The stack of a queue's visible toasts, on the system layer above any modal and pinned bottom-right. Pointer hover or keyboard focus inside holds the timeouts.

### Example

```tsx
const queue = new ToastQueue<{ title: string }>();
queue.add({ title: "Saved" });

const Item = ({ toast }: { toast: QueuedToast<{ title: string }> }) => (
  <Toast<{ title: string }> toast={toast}>
    <ToastContent>
      <Text slot="title">{toast.content.title}</Text>
    </ToastContent>
    <Button slot="close">x</Button>
  </Toast>
);

const Demo = () => (
  <div className="flex flex-row items-start w-full min-w-[48ch] h-[64px]">
    <Button onPress={() => void queue.add({ title: "Saved" })}>Save</Button>
    <ToastRegion<{ title: string }> queue={queue}>{Item}</ToastRegion>
  </div>
);
```

### Props

| Prop | Type | Default | Description |
| --- | --- | --- | --- |
| `id` | `string` |  | Element id. |
| `queue` | `ToastQueue<Content>` |  | The queue the region shows. |
| `children` | `(props: { toast }) => ReactNode` |  | Renders one toast. |
| `aria-label` | `string` | `"Notifications"` | Names the region. |
| `className` | `string \| function` |  | Classes; a string replaces the defaults. |
| `style` | `CSSProperties \| function` |  | Inline style. |
| `slot` | `string \| null` |  | Slot name for ToastRegionContext. |

### Render props

| Name | Type | Description |
| --- | --- | --- |
| `visibleToasts` | `QueuedToast[]` | The toasts on screen. |

### Keyboard

| Key | Action |
| --- | --- |
| Tab | Reaches a toast's close button; keyboard focus inside holds the timeouts. |
| F6 | Moves focus into the region; pressed inside it, returns focus to where it came from. |

### Accessibility

- Role: region
- Accessible name: aria-label, default Notifications
- Render it directly in the application root: it is pinned to the corner of its container.
- It renders nothing while the queue is empty.
