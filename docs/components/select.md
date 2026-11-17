# Select

<!-- Generated from select.doc.tsx by scripts/docs/components.mjs. Do not edit by hand. -->

Group: Selection. To see it live, run `npm run showcase` and open **Select**.

A labelled choice of one option from a popup list. Enter, Space, a press or ArrowDown opens it, typing on the closed button picks a match, and focus returns to the button when it closes.

## Example

```tsx
const Demo = () => (
  <Select name="fruit" isRequired>
    <Label>Fruit</Label>
    <Button>
      <SelectValue />
      <span>▼</span>
    </Button>
    <Text slot="description">Pick one</Text>
    <FieldError />
    <Popover>
      <ListBox>
        <ListBoxItem id="apple">Apple</ListBoxItem>
        <ListBoxItem id="banana">Banana</ListBoxItem>
        <ListBoxItem id="cherry">Cherry</ListBoxItem>
      </ListBox>
    </Popover>
  </Select>
);
```

### Invalid

```tsx
const Invalid = () => (
  <Select isInvalid>
    <Label>Fruit</Label>
    <Button>
      <SelectValue />
      <span>▼</span>
    </Button>
    <FieldError>Choose a fruit</FieldError>
    <Popover>
      <ListBox>
        <ListBoxItem id="apple">Apple</ListBoxItem>
        <ListBoxItem id="banana">Banana</ListBoxItem>
      </ListBox>
    </Popover>
  </Select>
);
```

### Disabled

```tsx
const Disabled = () => (
  <Select isDisabled>
    <Label>Fruit</Label>
    <Button>
      <SelectValue />
      <span>▼</span>
    </Button>
    <Popover>
      <ListBox>
        <ListBoxItem id="apple">Apple</ListBoxItem>
        <ListBoxItem id="banana">Banana</ListBoxItem>
      </ListBox>
    </Popover>
  </Select>
);
```

### Small

```tsx
const Small = () => (
  <Select aria-label="Fruit" size="sm">
    <Button>
      <SelectValue />
      <span>▼</span>
    </Button>
    <Popover>
      <ListBox>
        <ListBoxItem id="apple">Apple</ListBoxItem>
        <ListBoxItem id="banana">Banana</ListBoxItem>
      </ListBox>
    </Popover>
  </Select>
);
```

## Props

| Prop | Type | Default | Description |
| --- | --- | --- | --- |
| `id` | `string` |  | Element id. |
| `selectedKey` | `Key \| null` |  | The selected key (controlled); null for none. |
| `defaultSelectedKey` | `Key \| null` |  | The initially selected key (uncontrolled). |
| `onSelectionChange` | `(key: Key \| null) => void` |  | Called with the chosen key. |
| `isOpen` | `boolean` |  | Whether the list is open (controlled). |
| `defaultOpen` | `boolean` |  | Whether the list starts open. |
| `onOpenChange` | `(isOpen: boolean) => void` |  | Called when the list opens or closes. |
| `placeholder` | `string` | `"Select an item"` | Shown by SelectValue while nothing is selected. |
| `size` | `"sm" \| "md" \| "lg"` | `"md"` | The height of the trigger Button, which is styled as a field: medium is three rows tall, large five, small one. A className on the Button replaces that styling. |
| `isDisabled` | `boolean` | `false` | Cannot be opened. |
| `isRequired` | `boolean` | `false` | A choice is required; an empty one blocks a Form submit. |
| `isInvalid` | `boolean` |  | Marks the select invalid (controlled). |
| `validate` | `(key: Key) => ValidationResult` |  | Returns the error message(s) of an invalid choice; nothing or true when valid. |
| `validationBehavior` | `"native" \| "aria"` | `"native"` | Defaults to the enclosing Form's behavior. Native holds an error back until a choice is made or the Form submits, and blocks submit; aria shows it live. |
| `disabledKeys` | `Iterable<Key>` |  | Options that cannot be chosen; defaults to the ListBox's. |
| `name` | `string` |  | The key of the value in Form's submitted data. |
| `autoFocus` | `boolean` |  | Focus the button on mount. |
| `onFocus` | `(event) => void` |  | Called when the button gains focus. |
| `onBlur` | `(event) => void` |  | Called when the button loses focus. |
| `onFocusChange` | `(isFocused: boolean) => void` |  | Called when the button gains or loses focus. |
| `aria-label` | `string` |  | The name when there is no Label. |
| `aria-labelledby` | `string` |  | Ids of elements that name the select. |
| `aria-describedby` | `string` |  | Ids of elements that describe it. |
| `className` | `string \| (values) => string` |  | Replaces the default utilities. |
| `style` | `CSSProperties \| (values) => CSSProperties` |  | Inline declarations. |
| `children` | `ReactNode` |  | Label, a Button with a SelectValue, Text slot=description, FieldError, and a Popover holding a literal ListBox: the options are read from it. |

## Render props

| Name | Type | Description |
| --- | --- | --- |
| `isOpen` | `boolean` | The list is open. |
| `isDisabled` | `boolean` | The select is disabled. |
| `isInvalid` | `boolean` | The choice is invalid. |
| `isRequired` | `boolean` | A choice is required. |
| `isFocused` | `boolean` | The button has focus. |

## Data attributes

| Attribute | Description |
| --- | --- |
| `data-state` | "open" while the list is open. |
| `data-disabled` | The select is disabled. |
| `data-invalid` | The choice is invalid. |
| `data-required` | A choice is required. |
| `data-focused` | The button has focus. |

## Keyboard

| Key | Action |
| --- | --- |
| Enter / Space on the button | On the button, opens the list at the selected (else first) option. |
| ArrowDown / ArrowUp | On the button, opens the list at the first or last option. |
| A letter | On the closed button, selects the next option whose text starts with what was typed. |
| Enter / Space in the list | In the list, chooses the focused option and closes it. |
| Escape | Closes the list without choosing and focuses the button. |

## Accessibility

- Role: combobox
- Accessible name: the SelectValue text and the Label, or aria-label
- States: expanded, disabled, invalid, required
- The button publishes aria-expanded and aria-haspopup="listbox"; the popup is a listbox named by the Label.
- The description and FieldError describe the button.

## Anatomy

- `SelectValue`: The selected option of the enclosing Select, or its placeholder. Put it inside the trigger Button.

## SelectValue

The selected option of the enclosing Select, or its placeholder. Put it inside the trigger Button.

### Example

```tsx
const Demo = () => (
  <Select aria-label="Size" defaultSelectedKey="m">
    <Button>
      <SelectValue />
    </Button>
    <Popover>
      <ListBox>
        <ListBoxItem id="s">Small</ListBoxItem>
        <ListBoxItem id="m">Medium</ListBoxItem>
      </ListBox>
    </Popover>
  </Select>
);
```

#### Placeholder

```tsx
const Placeholder = () => (
  <Select aria-label="Size" placeholder="Pick a size">
    <Button>
      <SelectValue />
    </Button>
    <Popover>
      <ListBox>
        <ListBoxItem id="s">Small</ListBoxItem>
      </ListBox>
    </Popover>
  </Select>
);
```

### Props

| Prop | Type | Default | Description |
| --- | --- | --- | --- |
| `id` | `string` |  | Element id. |
| `placeholder` | `string` |  | Shown while nothing is selected; Select's placeholder supplies it. |
| `className` | `string \| (values) => string` |  | Replaces the default utilities. |
| `style` | `CSSProperties \| (values) => CSSProperties` |  | Inline declarations. |
| `children` | `ReactNode \| (values) => ReactNode` |  | Replaces the selected option's content; a function receives the selection. |

### Render props

| Name | Type | Description |
| --- | --- | --- |
| `selectedItem` | `Node \| null` | The selected option's node. |
| `selectedText` | `string` | The selected option's text. |
| `isEmpty` | `boolean` | Nothing is selected: the placeholder shows. |

### Data attributes

| Attribute | Description |
| --- | --- |
| `data-empty` | Nothing is selected. |

### Accessibility

- Role: none
- Accessible name: its text names the Select's button
- The button's accessible name starts with this text.
