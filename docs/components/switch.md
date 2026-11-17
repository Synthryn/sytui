# Switch

<!-- Generated from switch.doc.tsx by scripts/docs/components.mjs. Do not edit by hand. -->

Group: Selection. To see it live, run `npm run showcase` and open **Switch**.

A setting that is on or off and takes effect at once, flipped by Space or a click.

## Example

```tsx
const Demo = () => (
  <div className="flex flex-col">
    <Switch defaultSelected>Notifications</Switch>
    <Switch>Airplane mode</Switch>
  </div>
);
```

### Disabled

```tsx
const Disabled = () => (
  <div className="flex flex-col">
    <Switch isDisabled>Locked off</Switch>
    <Switch isDisabled defaultSelected>
      Locked on
    </Switch>
  </div>
);
```

### Read only

```tsx
const ReadOnly = () => <Switch isReadOnly>Managed by policy</Switch>;
```

### ASCII glyphs

```tsx
const ASCIIGlyphs = () => (
  <Switch glyphs="ascii" defaultSelected>
    Plain
  </Switch>
);
```

## Props

| Prop | Type | Default | Description |
| --- | --- | --- | --- |
| `id` | `string` |  | Element id. |
| `isSelected` | `boolean` |  | The controlled state; pair it with onChange. |
| `defaultSelected` | `boolean` | `false` | The initial state of an uncontrolled switch. |
| `isDisabled` | `boolean` | `false` | Leaves the Tab order and ignores input. |
| `isReadOnly` | `boolean` | `false` | Stays focusable but never changes. |
| `glyphs` | `"unicode" \| "ascii"` | `"unicode"` | Which default glyphs draw the track. |
| `onChange` | `(isSelected: boolean) => void` |  | Called with the new state. |
| `autoFocus` | `boolean` |  | Takes focus when it mounts. |
| `excludeFromTabOrder` | `boolean` |  | Keeps it focusable by ref but off the Tab walk. |
| `onPress` | `(event: PressEvent) => void` |  | Also onPressStart, onPressEnd and onPressChange; onHoverStart, onHoverEnd, onHoverChange; onFocus, onBlur, onFocusChange; onKeyDown, onKeyUp. |
| `aria-label` | `string` |  | Names the switch when its content is not plain text. |
| `aria-labelledby` | `string` |  | Id of the element naming the switch. |
| `aria-describedby` | `string` |  | Id of the element describing the switch. |
| `slot` | `string \| null` |  | Names the slot of SwitchContext to read. |
| `className` | `string \| (values) => string` | `"flex flex-row gap-1 ..."` | Replaces the default utilities. |
| `style` | `CSSProperties \| (values) => CSSProperties` |  | Inline declarations. |
| `children` | `ReactNode \| (values) => ReactNode` |  | The label after the default track, or a function that draws the whole content (give it aria-label). |
| `ref` | `Ref<DirectHandle>` |  | The switch's host element. |

## Render props

| Name | Type | Description |
| --- | --- | --- |
| `isSelected` | `boolean` | The switch is on. |
| `isHovered` | `boolean` | The pointer is over the switch. |
| `isPressed` | `boolean` | A mouse button is held on it (data-pressed). |
| `isFocused` | `boolean` | It holds focus. |
| `isFocusVisible` | `boolean` | It holds focus by keyboard. |
| `isDisabled` | `boolean` | It is disabled. |
| `isReadOnly` | `boolean` | It is read only. |

## Data attributes

| Attribute | Description |
| --- | --- |
| `data-selected` | Present while the switch is on. |
| `data-hovered` | Present while the pointer is over it. |
| `data-focused` | Present while it holds focus. |
| `data-focus-visible` | Present while it holds focus by keyboard. |
| `data-disabled` | Present while disabled. |
| `data-readonly` | Present while read only. |

## Keyboard

| Key | Action |
| --- | --- |
| Space | Flips the switch. |
| Tab | Moves to and from the switch. |

## Accessibility

- Role: switch
- Accessible name: its label text, else aria-label
- States: checked, disabled
- Enter does not flip it, as in React Aria.
- Read-only is a styling state; the accessibility contract does not carry it.
