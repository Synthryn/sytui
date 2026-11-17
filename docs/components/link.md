# Link

<!-- Generated from link.doc.tsx by scripts/docs/components.mjs. Do not edit by hand. -->

Group: Actions. To see it live, run `npm run showcase` and open **Link**.

A pressable link activated by Enter or a click, never by Space. It reports hover, press, focus, current and disabled state.

## Example

```tsx
const Demo = () => (
  <div className="flex flex-col gap-1">
    <Link onPress={() => undefined}>Documentation</Link>
    <Link aria-current="page">Home</Link>
  </div>
);
```

### Disabled

```tsx
const Disabled = () => <Link isDisabled>Unavailable</Link>;
```

## Props

| Prop | Type | Default | Description |
| --- | --- | --- | --- |
| `id` | `string` |  | Element id. |
| `isDisabled` | `boolean` | `false` | Removes the link from the Tab order and ignores every press. |
| `autoFocus` | `boolean` |  | Takes focus when it mounts. |
| `excludeFromTabOrder` | `boolean` |  | Leaves the link reachable by ref.focus() but off the Tab walk. |
| `aria-current` | `string` |  | Marks the link as the current location, for example "page"; "false" unmarks it. |
| `aria-label` | `string` |  | Names a link whose children have no text. |
| `aria-labelledby` | `string` |  | Id of the element naming the link. |
| `aria-describedby` | `string` |  | Id of the element describing the link. |
| `onPress` | `(event: PressEvent) => void` |  | Called on a press. |
| `onPressStart` | `(event: PressEvent) => void` |  | Called when a press begins. |
| `onPressEnd` | `(event: PressEvent) => void` |  | Called when a press ends, also away from the link. |
| `onPressChange` | `(isPressed: boolean) => void` |  | Called with true on press start and false on press end. |
| `onHoverStart` | `(event: StateEvent) => void` |  | Called when the pointer enters. |
| `onHoverEnd` | `(event: StateEvent) => void` |  | Called when the pointer leaves. |
| `onHoverChange` | `(isHovering: boolean) => void` |  | Called when hover starts or ends. |
| `onFocus` | `(event: StateEvent) => void` |  | Called on focus. |
| `onBlur` | `(event: StateEvent) => void` |  | Called on blur. |
| `onFocusChange` | `(isFocused: boolean) => void` |  | Called when focus is gained or lost. |
| `onKeyDown` | `(event: KeyboardEvent) => void` |  | Called on key down. |
| `onKeyUp` | `(event: KeyboardEvent) => void` |  | Called on key up. |
| `slot` | `string \| null` |  | Names the slot of LinkContext to read. |
| `className` | `string \| (values) => string` |  | Replaces the default utilities. |
| `style` | `CSSProperties \| (values) => CSSProperties` |  | Inline declarations. |
| `children` | `ReactNode \| (values) => ReactNode` |  | The link's content. |
| `ref` | `Ref<DirectHandle>` |  | The link's host element. |

## Render props

| Name | Type | Description |
| --- | --- | --- |
| `isHovered` | `boolean` | The pointer is over the link. |
| `isPressed` | `boolean` | A mouse press is held (data-pressed); a key press is instant and never held. |
| `isFocused` | `boolean` | The link holds focus. |
| `isFocusVisible` | `boolean` | It holds focus after a key press. |
| `isDisabled` | `boolean` | The link is disabled. |
| `isCurrent` | `boolean` | aria-current marks the link. |

## Data attributes

| Attribute | Description |
| --- | --- |
| `data-hovered` | Present while the pointer is over the link. |
| `data-pressed` | Present while a mouse press is held. |
| `data-focused` | Present while the link holds focus. |
| `data-focus-visible` | Present while focused after a key press. |
| `data-disabled` | Present while disabled. |
| `data-current` | Present while aria-current marks the link. |

## Keyboard

| Key | Action |
| --- | --- |
| Enter | Presses the link. |
| Space | Does nothing: a link is not a button. |

## Accessibility

- Role: link
- Accessible name: aria-label, else the text of its children
- States: current
- `aria-current` (a token such as `page`, or bare) is published as the link's `current` state; disabled is style only.
- The link has no href: a terminal has nowhere to navigate, so onPress does the work.
- The host routes Space as text, which no key handler sees: the link drops a keyboard press that no Enter key down preceded.
