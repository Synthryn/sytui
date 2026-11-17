# Button

<!-- Generated from button.doc.tsx by scripts/docs/components.mjs. Do not edit by hand. -->

Group: Actions. To see it live, run `npm run showcase` and open **Button**.

A pressable control activated by Enter, Space or a click. It reports hover, press, focus, disabled and pending state for styling.

## Example

```tsx
const Demo = () => (
  <div className="flex flex-row flex-wrap gap-2">
    <Button onPress={() => undefined}>Save</Button>
    <Button variant="secondary">Cancel</Button>
    <Button variant="destructive">Delete</Button>
    <Button variant="quiet">Skip</Button>
  </div>
);
```

### Disabled and pending

```tsx
const DisabledAndPending = () => (
  <div className="flex flex-row flex-wrap gap-2">
    <Button isDisabled>Disabled</Button>
    <Button isPending>Saving</Button>
  </div>
);
```

### Small

```tsx
const Small = () => (
  <div className="flex flex-row flex-wrap gap-2">
    <Button size="sm">Save</Button>
    <Button size="sm" variant="secondary">
      Cancel
    </Button>
  </div>
);
```

## Props

| Prop | Type | Default | Description |
| --- | --- | --- | --- |
| `id` | `string` |  | Element id. |
| `variant` | `"primary" \| "secondary" \| "destructive" \| "quiet"` | `"primary"` | The emphasis of the default styling. A string className replaces it entirely. |
| `size` | `"sm" \| "md" \| "lg"` | `"md"` | Medium adds a row above and below the label (three rows, the height of a field and a select, so they line up in one row); large adds two; small is one row. A quiet small button keeps a 48 px hit target around its glyph. |
| `isDisabled` | `boolean` | `false` | Removes the button from the Tab order and ignores every press. |
| `isPending` | `boolean` | `false` | Keeps focus but ignores presses and publishes the disabled state. |
| `autoFocus` | `boolean` |  | Takes focus when it mounts. |
| `type` | `"button" \| "submit" \| "reset"` | `"button"` | submit and reset press the enclosing Form's submit or reset after onPress. |
| `excludeFromTabOrder` | `boolean` |  | Leaves the button reachable by ref.focus() but off the Tab walk. |
| `aria-label` | `string` |  | Names a button whose children have no text. |
| `aria-labelledby` | `string` |  | Id of the element naming the button. |
| `aria-describedby` | `string` |  | Id of the element describing the button. |
| `onPress` | `(event: PressEvent) => void` |  | Called on a press. |
| `onPressStart` | `(event: PressEvent) => void` |  | Called when a press begins. |
| `onPressEnd` | `(event: PressEvent) => void` |  | Called when a press ends, also away from the button. |
| `onPressChange` | `(isPressed: boolean) => void` |  | Called with true on press start and false on press end. |
| `onHoverStart` | `(event: StateEvent) => void` |  | Called when the pointer enters. |
| `onHoverEnd` | `(event: StateEvent) => void` |  | Called when the pointer leaves. |
| `onHoverChange` | `(isHovering: boolean) => void` |  | Called when hover starts or ends. |
| `onFocus` | `(event: StateEvent) => void` |  | Called on focus. |
| `onBlur` | `(event: StateEvent) => void` |  | Called on blur. |
| `onFocusChange` | `(isFocused: boolean) => void` |  | Called when focus is gained or lost. |
| `onKeyDown` | `(event: KeyboardEvent) => void` |  | Called on key down. |
| `onKeyUp` | `(event: KeyboardEvent) => void` |  | Called on key up. |
| `slot` | `string \| null` |  | Names the slot of ButtonContext to read. |
| `className` | `string \| (values) => string` |  | Replaces the default utilities. |
| `style` | `CSSProperties \| (values) => CSSProperties` |  | Inline declarations. |
| `children` | `ReactNode \| (values) => ReactNode` |  | The button's content. |
| `ref` | `Ref<DirectHandle>` |  | The button's host element. |

## Render props

| Name | Type | Description |
| --- | --- | --- |
| `isHovered` | `boolean` | The pointer is over the button. |
| `isPressed` | `boolean` | A mouse press is held (data-pressed); a key press is instant and never held. |
| `isFocused` | `boolean` | The button holds focus. |
| `isFocusVisible` | `boolean` | It holds focus after a key press. |
| `isDisabled` | `boolean` | The button is disabled. |
| `isPending` | `boolean` | The button is pending. |

## Data attributes

| Attribute | Description |
| --- | --- |
| `data-hovered` | Present while the pointer is over the button. |
| `data-pressed` | Present while a mouse press is held. |
| `data-focused` | Present while the button holds focus. |
| `data-focus-visible` | Present while focused after a key press. |
| `data-disabled` | Present while disabled. |
| `data-pending` | Present while pending. |

## Keyboard

| Key | Action |
| --- | --- |
| Enter | Presses the button. |
| Space | Presses the button. |

## Accessibility

- Role: button
- Accessible name: aria-label, else the text of its children
- States: disabled
- A pending button publishes the disabled state and stays focusable.
- data-pressed is present only during a mouse press.
