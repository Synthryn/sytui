# Checkbox

<!-- Generated from checkbox.doc.tsx by scripts/docs/components.mjs. Do not edit by hand. -->

Group: Selection. To see it live, run `npm run showcase` and open **Checkbox**.

A box that is on, off or mixed, toggled by Space or a click. Inside a CheckboxGroup its value joins the group's.

## Example

```tsx
const Demo = () => (
  <div className="flex flex-col">
    <Checkbox defaultSelected>Subscribe to updates</Checkbox>
    <Checkbox>Accept the terms</Checkbox>
  </div>
);
```

### Indeterminate

```tsx
const Indeterminate = () => <Checkbox isIndeterminate>Select all</Checkbox>;
```

### Disabled and invalid

```tsx
const DisabledAndInvalid = () => (
  <div className="flex flex-col">
    <Checkbox isDisabled>Unavailable</Checkbox>
    <Checkbox isInvalid>Required consent</Checkbox>
  </div>
);
```

### Read only and required

```tsx
const ReadOnlyAndRequired = () => (
  <div className="flex flex-col">
    <Checkbox isReadOnly defaultSelected>
      Locked
    </Checkbox>
    <Checkbox isRequired>Agree</Checkbox>
  </div>
);
```

### ASCII glyphs

```tsx
const ASCIIGlyphs = () => (
  <Checkbox glyphs="ascii" defaultSelected>
    Plain
  </Checkbox>
);
```

## Props

| Prop | Type | Default | Description |
| --- | --- | --- | --- |
| `id` | `string` |  | Element id. |
| `value` | `string` |  | The value this checkbox adds to its CheckboxGroup; required inside one. |
| `isSelected` | `boolean` |  | The controlled selection; pair it with onChange. |
| `defaultSelected` | `boolean` | `false` | The initial selection of an uncontrolled checkbox. |
| `isIndeterminate` | `boolean` | `false` | Shows the mixed glyph; a press still toggles the selection underneath. |
| `isDisabled` | `boolean` | `false` | Leaves the Tab order and ignores input. |
| `isReadOnly` | `boolean` | `false` | Stays focusable but never changes. |
| `isRequired` | `boolean` | `false` | Marks the checkbox required for styling. |
| `isInvalid` | `boolean` | `false` | Marks the checkbox invalid for styling. |
| `glyphs` | `"unicode" \| "ascii"` | `"unicode"` | Which default glyphs draw the box. |
| `onChange` | `(isSelected: boolean) => void` |  | Called with the new selection. |
| `autoFocus` | `boolean` |  | Takes focus when it mounts. |
| `excludeFromTabOrder` | `boolean` |  | Keeps it focusable by ref but off the Tab walk. |
| `onPress` | `(event: PressEvent) => void` |  | Also onPressStart, onPressEnd and onPressChange; onHoverStart, onHoverEnd, onHoverChange; onFocus, onBlur, onFocusChange; onKeyDown, onKeyUp. |
| `aria-label` | `string` |  | Names the checkbox when its content is not plain text. |
| `aria-labelledby` | `string` |  | Id of the element naming the checkbox. |
| `aria-describedby` | `string` |  | Id of the element describing the checkbox. |
| `slot` | `string \| null` |  | Names the slot of CheckboxContext to read. |
| `className` | `string \| (values) => string` | `"flex flex-row gap-1 ..."` | Replaces the default utilities. |
| `style` | `CSSProperties \| (values) => CSSProperties` |  | Inline declarations. |
| `children` | `ReactNode \| (values) => ReactNode` |  | The label after the default glyph, or a function that draws the whole content (give it aria-label). |
| `ref` | `Ref<DirectHandle>` |  | The checkbox's host element. |

## Render props

| Name | Type | Description |
| --- | --- | --- |
| `isSelected` | `boolean` | The box is on. |
| `isIndeterminate` | `boolean` | The box shows the mixed state. |
| `isHovered` | `boolean` | The pointer is over the checkbox. |
| `isPressed` | `boolean` | A mouse button is held on it (data-pressed). |
| `isFocused` | `boolean` | It holds focus. |
| `isFocusVisible` | `boolean` | It holds focus by keyboard. |
| `isDisabled` | `boolean` | It is disabled. |
| `isReadOnly` | `boolean` | It is read only. |
| `isInvalid` | `boolean` | It is invalid. |
| `isRequired` | `boolean` | It is required. |

## Data attributes

| Attribute | Description |
| --- | --- |
| `data-selected` | Present while the box is on. |
| `data-indeterminate` | Present while the box is mixed. |
| `data-hovered` | Present while the pointer is over it. |
| `data-focused` | Present while it holds focus. |
| `data-focus-visible` | Present while it holds focus by keyboard. |
| `data-disabled` | Present while disabled. |
| `data-readonly` | Present while read only. |
| `data-invalid` | Present while invalid. |
| `data-required` | Present while required. |

## Keyboard

| Key | Action |
| --- | --- |
| Space | Toggles the checkbox. |
| Tab | Moves to and from the checkbox; each one in a group is a stop. |

## Accessibility

- Role: checkbox
- Accessible name: its label text, else aria-label
- States: checked, disabled
- Enter does not toggle, as in React Aria.
- The accessibility contract carries a boolean checked: the mixed state publishes as unchecked (aria-checked stays mixed on the element).
- Invalid, read-only and required are styling states; the contract does not carry them.

## Anatomy

- `CheckboxGroup`: Owns the selection of the checkboxes inside it as a list of values. Its Label names it and its description describes it.

## CheckboxGroup

Owns the selection of the checkboxes inside it as a list of values. Its Label names it and its description describes it.

### Example

```tsx
const Demo = () => (
  <CheckboxGroup defaultValue={["email"]}>
    <Label>Notify me by</Label>
    <Checkbox value="email">Email</Checkbox>
    <Checkbox value="sms">SMS</Checkbox>
    <Checkbox value="push">Push</Checkbox>
    <Text slot="description">Pick any</Text>
  </CheckboxGroup>
);
```

#### Disabled and invalid

```tsx
const DisabledAndInvalid = () => (
  <CheckboxGroup aria-label="Toppings" isDisabled isInvalid>
    <Checkbox value="cheese">Cheese</Checkbox>
    <Checkbox value="olives">Olives</Checkbox>
  </CheckboxGroup>
);
```

#### Read only and required

```tsx
const ReadOnlyAndRequired = () => (
  <CheckboxGroup aria-label="Terms" isReadOnly isRequired defaultValue={["a"]}>
    <Checkbox value="a">Accept</Checkbox>
    <Checkbox value="b">Subscribe</Checkbox>
  </CheckboxGroup>
);
```

### Props

| Prop | Type | Default | Description |
| --- | --- | --- | --- |
| `id` | `string` |  | Element id. |
| `value` | `readonly string[]` |  | The controlled selected values; pair it with onChange. |
| `defaultValue` | `readonly string[]` | `[]` | The initially selected values of an uncontrolled group. |
| `onChange` | `(value: string[]) => void` |  | Called with the selected values after a checkbox toggles. |
| `isDisabled` | `boolean` | `false` | Disables every checkbox inside. |
| `isReadOnly` | `boolean` | `false` | Keeps the checkboxes focusable but unchangeable. |
| `isRequired` | `boolean` | `false` | Marks the group required for styling. |
| `isInvalid` | `boolean` | `false` | Marks the group invalid; a FieldError inside renders. |
| `aria-label` | `string` |  | Names the group without a Label. |
| `aria-labelledby` | `string` |  | Id of the element naming the group. |
| `aria-describedby` | `string` |  | Id of the element describing the group. |
| `slot` | `string \| null` |  | Names the slot of CheckboxGroupContext to read. |
| `className` | `string \| (values) => string` | `"flex flex-col w-fit"` | Replaces the default utilities. |
| `style` | `CSSProperties \| (values) => CSSProperties` |  | Inline declarations. |
| `children` | `ReactNode \| (values) => ReactNode` |  | The Label, the Checkboxes, a description and a FieldError. |
| `ref` | `Ref<DirectHandle>` |  | The group's host element. |

### Render props

| Name | Type | Description |
| --- | --- | --- |
| `isDisabled` | `boolean` | The group is disabled. |
| `isReadOnly` | `boolean` | The group is read only. |
| `isRequired` | `boolean` | The group is required. |
| `isInvalid` | `boolean` | The group is invalid. |
| `isFocusWithin` | `boolean` | A checkbox inside holds focus. |

### Data attributes

| Attribute | Description |
| --- | --- |
| `data-disabled` | Present while disabled. |
| `data-readonly` | Present while read only. |
| `data-required` | Present while required. |
| `data-invalid` | Present while invalid. |
| `data-focus-within` | Present while a checkbox inside holds focus. |

### Keyboard

| Key | Action |
| --- | --- |
| Tab | Visits each checkbox in turn. |
| Space | Toggles the focused checkbox. |

### Accessibility

- Role: group
- Accessible name: its Label, else aria-label
- States: disabled
- A group with neither a Label nor aria-label is not published.
- A Text inside the group needs slot="description" or slot="errorMessage".
