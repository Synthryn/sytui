# TextArea

<!-- Generated from text-area.doc.tsx by scripts/docs/components.mjs. Do not edit by hand. -->

Group: Text input. To see it live, run `npm run showcase` and open **TextArea**.

A multi-line text input for a TextField: Enter inserts a newline and Up and Down move the caret between lines.

## Example

```tsx
const Demo = () => (
  <TextField defaultValue={"First line\nSecond line"}>
    <Label>Notes</Label>
    <TextArea />
  </TextField>
);
```

### Two fields

```tsx
const TwoFields = () => (
  <div className="flex flex-col gap-1">
    <TextField aria-label="First" defaultValue="first">
      <TextArea />
    </TextField>
    <TextField aria-label="Second" defaultValue="second">
      <TextArea />
    </TextField>
  </div>
);
```

### Invalid

```tsx
const InvalidExample = () => (
  <TextField isInvalid defaultValue="too short">
    <Label>Bio</Label>
    <TextArea />
  </TextField>
);
```

### Disabled

```tsx
const DisabledExample = () => (
  <TextField isDisabled defaultValue="locked">
    <Label>Log</Label>
    <TextArea />
  </TextField>
);
```

## Props

| Prop | Type | Default | Description |
| --- | --- | --- | --- |
| `value` | `string` |  | The controlled value. |
| `defaultValue` | `string` |  | The initial value when uncontrolled. |
| `onChange` | `(value: string) => void` |  | Called with the edited value, newlines included. |
| `placeholder` | `string` |  | Shown while empty. |
| `isDisabled` | `boolean` | `false` | Blocks editing, focus and events. |
| `isReadOnly` | `boolean` | `false` | Keeps the value focusable but not editable. |
| `isInvalid` | `boolean` | `false` | Publishes aria-invalid and styles the error. |
| `autoFocus` | `boolean` |  | Focuses the input on mount. |
| `onSelectionChange` | `({ cursor, selectionStart, selectionEnd }) => void` |  | The caret or selection moved. |
| `className` | `string \| (values) => string` | `bordered, three lines high` | Replaces the default utilities; give it a height to change the visible lines. |
| `style` | `CSSProperties \| (values) => CSSProperties` |  | Inline declarations. |
| `children` | `ReactNode \| (values) => ReactNode` |  | Unused by a text input; accepted for the shared render-prop shape. |
| `ref` | `Ref<DirectHandle>` |  | The input's host element. |

## Render props

| Name | Type | Description |
| --- | --- | --- |
| `isHovered` | `boolean` | The pointer is over the input. |
| `isFocused` | `boolean` | The input has focus. |
| `isFocusVisible` | `boolean` | The input has focus by keyboard. |
| `isDisabled` | `boolean` | The input is disabled. |
| `isInvalid` | `boolean` | The input is invalid. |

## Data attributes

| Attribute | Description |
| --- | --- |
| `data-focused` | Present while focused. |
| `data-focus-visible` | Present while focused by keyboard. |
| `data-disabled` | Present while disabled. |
| `data-invalid` | Present while invalid. |

## Keyboard

| Key | Action |
| --- | --- |
| Enter | Inserts a newline (it never submits a Form). |
| Up / Down | Moves the caret between lines. |
| Left / Right / Home / End | Moves the caret. |

## Accessibility

- Role: textbox
- Accessible name: its Label, else aria-label, else the placeholder
- States: disabled, value
- Invalid, read-only and required are published as aria-* props only.
