# ToggleButton

<!-- Generated from toggle-button.doc.tsx by scripts/docs/components.mjs. Do not edit by hand. -->

Group: Actions. To see it live, run `npm run showcase` and open **ToggleButton**.

A button that switches between selected and not selected on press, alone or inside a ToggleButtonGroup. It publishes the selected state.

## Example

```tsx
const Demo = () => (
  <div className="flex flex-col gap-1">
    <ToggleButton defaultSelected>Bold</ToggleButton>
    <ToggleButton>Italic</ToggleButton>
  </div>
);
```

### Disabled

```tsx
const Disabled = () => (
  <ToggleButton isDisabled isSelected>
    Locked
  </ToggleButton>
);
```

## Props

| Prop | Type | Default | Description |
| --- | --- | --- | --- |
| `id` | `string` |  | Element id; inside a ToggleButtonGroup it is the button's key and is required. |
| `isSelected` | `boolean` |  | The selected state (controlled). |
| `defaultSelected` | `boolean` | `false` | The initial selected state (uncontrolled). |
| `onChange` | `(isSelected: boolean) => void` |  | Called when the selected state changes; a group reports through onSelectionChange. |
| `isDisabled` | `boolean` | `false` | Removes the button from the Tab order and ignores every press. |
| `autoFocus` | `boolean` |  | Takes focus when it mounts. |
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
| `slot` | `string \| null` |  | Names the slot of ToggleButtonContext to read. |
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
| `isSelected` | `boolean` | The button is on. |

## Data attributes

| Attribute | Description |
| --- | --- |
| `data-hovered` | Present while the pointer is over the button. |
| `data-pressed` | Present while a mouse press is held. |
| `data-focused` | Present while the button holds focus. |
| `data-focus-visible` | Present while focused after a key press. |
| `data-disabled` | Present while disabled. |
| `data-selected` | Present while selected. |

## Keyboard

| Key | Action |
| --- | --- |
| Enter | Toggles the button. |
| Space | Toggles the button. |

## Accessibility

- Role: button
- Accessible name: aria-label, else the text of its children
- States: selected, disabled
- The on state is published as selected: the accessibility contract has no pressed state.
- data-pressed is present only during a mouse press.

## Anatomy

- `ToggleButtonGroup`: Groups ToggleButtons and keeps their selection, one at a time or many. Tab visits each button.

## ToggleButtonGroup

Groups ToggleButtons and keeps their selection, one at a time or many. Tab visits each button.

### Example

```tsx
const Demo = () => (
  <ToggleButtonGroup
    aria-label="Text style"
    selectionMode="multiple"
    defaultSelectedKeys={["bold"]}
  >
    <ToggleButton id="bold">Bold</ToggleButton>
    <ToggleButton id="italic">Italic</ToggleButton>
    <ToggleButton id="underline">Underline</ToggleButton>
  </ToggleButtonGroup>
);
```

#### Single selection, vertical and disabled

```tsx
const SingleSelectionVerticalAndDisabled = () => (
  <ToggleButtonGroup
    aria-label="Align"
    orientation="vertical"
    isDisabled
    defaultSelectedKeys={["left"]}
  >
    <ToggleButton id="left">Left</ToggleButton>
    <ToggleButton id="right">Right</ToggleButton>
  </ToggleButtonGroup>
);
```

### Props

| Prop | Type | Default | Description |
| --- | --- | --- | --- |
| `id` | `string` |  | Element id. |
| `selectionMode` | `"single" \| "multiple"` | `"single"` | Whether one button or any number can be selected. |
| `selectedKeys` | `Iterable<string>` |  | The ids of the selected buttons (controlled). |
| `defaultSelectedKeys` | `Iterable<string>` |  | The ids of the initially selected buttons (uncontrolled). |
| `onSelectionChange` | `(keys: Set<string>) => void` |  | Called with the new set of selected ids. |
| `disallowEmptySelection` | `boolean` | `false` | Keeps the last selected button on. |
| `isDisabled` | `boolean` | `false` | Disables every button of the group. |
| `orientation` | `"horizontal" \| "vertical"` | `"horizontal"` | Lays the buttons in a row or a column. |
| `aria-label` | `string` |  | Names the group; without it the text of its buttons names it. |
| `aria-labelledby` | `string` |  | Id of the element naming the group. |
| `slot` | `string \| null` |  | Names the slot of ToggleButtonGroupContext to read. |
| `className` | `string \| (values) => string` |  | Replaces the default utilities. |
| `style` | `CSSProperties \| (values) => CSSProperties` |  | Inline declarations. |
| `children` | `ReactNode \| (values) => ReactNode` |  | The ToggleButtons. |
| `ref` | `Ref<DirectHandle>` |  | The group's host element. |

### Render props

| Name | Type | Description |
| --- | --- | --- |
| `isDisabled` | `boolean` | The group is disabled. |
| `orientation` | `"horizontal" \| "vertical"` | The layout axis. |

### Data attributes

| Attribute | Description |
| --- | --- |
| `data-disabled` | Present while disabled. |
| `data-orientation` | The layout axis, horizontal or vertical. |

### Keyboard

| Key | Action |
| --- | --- |
| Tab | Moves to the next button; each button is a tab stop. |
| Enter / Space | Toggles the focused button. |

### Accessibility

- Role: group
- Accessible name: aria-label
- States: disabled
- Published as a group in both modes; a single-selection group is not a radiogroup.
- A group with neither aria-label nor text is not published.
