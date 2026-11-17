# TextField

<!-- Generated from text-field.doc.tsx by scripts/docs/components.mjs. Do not edit by hand. -->

Group: Text input. To see it live, run `npm run showcase` and open **TextField**.

A labelled single-line text entry that composes Label, Input, a description and FieldError. Enter submits the enclosing Form.

## Example

```tsx
const Demo = () => (
  <TextField
    name="email"
    isRequired
    validate={(value) => (value.includes("@") ? null : "Enter an email address")}
  >
    <Label>Email</Label>
    <Input placeholder="you@example.com" />
    <Text slot="description">We never share it</Text>
    <FieldError />
  </TextField>
);
```

### States

```tsx
const StatesExample = () => (
  <div className="flex flex-col gap-4">
    <TextField defaultValue="kitty">
      <Label>Default</Label>
      <Input />
    </TextField>
    <TextField defaultValue="kitty" isReadOnly>
      <Label>Read-only</Label>
      <Input />
    </TextField>
    <TextField defaultValue="kitty" isDisabled>
      <Label>Disabled</Label>
      <Input />
    </TextField>
    <TextField defaultValue="kitty" isRequired>
      <Label>Required</Label>
      <Input />
    </TextField>
    <TextField defaultValue="kitty" isInvalid>
      <Label>Invalid</Label>
      <Input />
    </TextField>
  </div>
);
```

### Invalid and required

```tsx
const InvalidAndRequired = () => (
  <TextField isRequired isInvalid defaultValue="abc">
    <Label>Code</Label>
    <Input />
    <Text slot="errorMessage">Use four digits</Text>
  </TextField>
);
```

### Disabled

```tsx
const DisabledExample = () => (
  <TextField isDisabled defaultValue="locked">
    <Label>Account</Label>
    <Input />
  </TextField>
);
```

### Read-only

```tsx
const ReadOnly = () => (
  <TextField isReadOnly defaultValue="kitty">
    <Label>Terminal</Label>
    <Input />
  </TextField>
);
```

## Props

| Prop | Type | Default | Description |
| --- | --- | --- | --- |
| `value` | `string` |  | The controlled value. |
| `defaultValue` | `string` |  | The initial value when uncontrolled. |
| `onChange` | `(value: string) => void` |  | Called with the edited value. |
| `name` | `string` |  | The key of the value in the data a Form submits. |
| `isDisabled` | `boolean` | `false` | Blocks editing, focus and events. |
| `isReadOnly` | `boolean` | `false` | Keeps the value focusable but not editable. |
| `isRequired` | `boolean` | `false` | An empty value is invalid when native validation judges it. |
| `isInvalid` | `boolean` |  | Marks the field invalid regardless of validate. |
| `validate` | `(value: string) => string \| string[] \| true \| null \| undefined` |  | Returns the error message(s) of an invalid value. |
| `validationBehavior` | `"native" \| "aria"` | `"native" (the Form default)` | Native holds errors back until blur, Enter or submit and blocks an invalid submit; aria shows them as the value changes. |
| `autoFocus` | `boolean` |  | Focuses the input on mount. |
| `excludeFromTabOrder` | `boolean` |  | Keeps the input off the Tab walk. |
| `onFocus` | `(event) => void` |  | The input gained focus. |
| `onBlur` | `(event) => void` |  | The input lost focus. |
| `onFocusChange` | `(isFocused: boolean) => void` |  | Focus changed. |
| `onKeyDown` | `(event) => void` |  | A key went down in the input. |
| `onKeyUp` | `(event) => void` |  | A key came up in the input. |
| `aria-label` | `string` |  | Names the input when there is no Label. |
| `aria-labelledby` | `string` |  | Id of an element naming the input. |
| `aria-describedby` | `string` |  | Id of an element describing the input. |
| `slot` | `string \| null` |  | Names the slot of TextFieldContext to read. |
| `id` | `string` |  | Element id of the field. |
| `className` | `string \| (values) => string` | `"flex-col"` | Replaces the default utilities. |
| `style` | `CSSProperties \| (values) => CSSProperties` |  | Inline declarations. |
| `children` | `ReactNode \| (values) => ReactNode` |  | Label, Input, Text slot=description and FieldError. |
| `ref` | `Ref<DirectHandle>` |  | The field's root element. |

## Render props

| Name | Type | Description |
| --- | --- | --- |
| `isEmpty` | `boolean` | The value is empty. |
| `isDisabled` | `boolean` | The field is disabled. |
| `isInvalid` | `boolean` | The field shows an error. |
| `isReadOnly` | `boolean` | The field is read-only. |
| `isRequired` | `boolean` | The field is required. |

## Data attributes

| Attribute | Description |
| --- | --- |
| `data-empty` | Present while the value is empty. |
| `data-disabled` | Present while disabled. |
| `data-invalid` | Present while an error shows. |
| `data-readonly` | Present while read-only. |
| `data-required` | Present while required. |

## Keyboard

| Key | Action |
| --- | --- |
| Enter | Commits the value and submits the enclosing Form. |
| Left / Right / Home / End | Moves the caret. |
| Backspace / Delete | Removes text. |

## Accessibility

- Role: textbox
- Accessible name: its Label, else aria-label, else the placeholder
- States: disabled, value
- The description and the error message describe the input (aria-describedby).
- Invalid, read-only and required are published as aria-invalid, aria-readonly and aria-required; the accessibility tree carries no state key for them.
- There is no password type: the native input cannot mask its text.

## Anatomy

- `Input`: A single-line text input. Inside a TextField or SearchField it takes its value, validation state and name from the field.

## Input

A single-line text input. Inside a TextField or SearchField it takes its value, validation state and name from the field.

### Example

```tsx
const Demo = () => <Input aria-label="Search" placeholder="Type here" />;
```

#### Two inputs

```tsx
const TwoInputs = () => (
  <div className="flex flex-col gap-1">
    <Input aria-label="First" defaultValue="first" />
    <Input aria-label="Second" defaultValue="second" />
  </div>
);
```

#### Small

```tsx
const SmallExample = () => <Input aria-label="Filter" size="sm" placeholder="Filter" />;
```

#### Invalid

```tsx
const InvalidExample = () => <Input aria-label="Code" isInvalid defaultValue="abc" />;
```

#### Disabled

```tsx
const DisabledExample = () => <Input aria-label="Account" isDisabled defaultValue="locked" />;
```

### Props

| Prop | Type | Default | Description |
| --- | --- | --- | --- |
| `value` | `string` |  | The controlled value. |
| `defaultValue` | `string` |  | The initial value when uncontrolled. |
| `onChange` | `(value: string) => void` |  | Called with the edited value. |
| `placeholder` | `string` |  | Shown while empty; names the input when nothing else does. |
| `size` | `"sm" \| "md" \| "lg"` | `"md"` | Medium is three rows tall with the text on the middle row; large is five; small is one row, for a field in a table cell or a toolbar. |
| `isDisabled` | `boolean` | `false` | Blocks editing, focus and events. |
| `isReadOnly` | `boolean` | `false` | Keeps the value focusable but not editable. |
| `isRequired` | `boolean` | `false` | Publishes aria-required. |
| `isInvalid` | `boolean` | `false` | Publishes aria-invalid and styles the error. |
| `autoFocus` | `boolean` |  | Focuses the input on mount. |
| `excludeFromTabOrder` | `boolean` |  | Keeps the input off the Tab walk. |
| `role` | `string` |  | Replaces the textbox role (SearchField sets searchbox). |
| `onFocus` | `(event) => void` |  | The input gained focus. |
| `onBlur` | `(event) => void` |  | The input lost focus. |
| `onFocusChange` | `(isFocused: boolean) => void` |  | Focus changed. |
| `onKeyDown` | `(event) => void` |  | A key went down; the handler owns the key unless it calls continuePropagation(). |
| `onKeyUp` | `(event) => void` |  | A key came up. |
| `onHoverStart` | `(event) => void` |  | The pointer entered the input. |
| `onHoverEnd` | `(event) => void` |  | The pointer left the input. |
| `onHoverChange` | `(isHovering: boolean) => void` |  | Hover changed. |
| `onSelectionChange` | `({ cursor, selectionStart, selectionEnd }) => void` |  | The caret or selection moved. |
| `slot` | `string \| null` |  | Names the slot of InputContext to read. |
| `id` | `string` |  | Element id. |
| `aria-label` | `string` |  | Names the input. |
| `aria-labelledby` | `string` |  | Id of an element naming the input. |
| `aria-describedby` | `string` |  | Id of an element describing the input. |
| `className` | `string \| (values) => string` | `bordered, focus and invalid tinted` | Replaces the default utilities. |
| `style` | `CSSProperties \| (values) => CSSProperties` |  | Inline declarations. |
| `children` | `ReactNode \| (values) => ReactNode` |  | Unused by a text input; accepted for the shared render-prop shape. |
| `ref` | `Ref<DirectHandle>` |  | The input's host element. |

### Render props

| Name | Type | Description |
| --- | --- | --- |
| `isHovered` | `boolean` | The pointer is over the input. |
| `isFocused` | `boolean` | The input has focus. |
| `isFocusVisible` | `boolean` | The input has focus by keyboard. |
| `isDisabled` | `boolean` | The input is disabled. |
| `isInvalid` | `boolean` | The input is invalid. |

### Data attributes

| Attribute | Description |
| --- | --- |
| `data-hovered` | Present while the pointer is over it. |
| `data-focused` | Present while focused. |
| `data-focus-visible` | Present while focused by keyboard. |
| `data-disabled` | Present while disabled. |
| `data-invalid` | Present while invalid. |

### Keyboard

| Key | Action |
| --- | --- |
| Left / Right / Home / End | Moves the caret. |
| Backspace / Delete | Removes text. |
| Shift + arrows | Extends the selection. |

### Accessibility

- Role: textbox
- Accessible name: aria-label, aria-labelledby, else the placeholder
- States: disabled, value
- Invalid, read-only and required are published as aria-* props only.
