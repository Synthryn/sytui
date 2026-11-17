# ComboBox

<!-- Generated from combo-box.doc.tsx by scripts/docs/components.mjs. Do not edit by hand. -->

Group: Text input. To see it live, run `npm run showcase` and open **ComboBox**.

A text input with a popup list of suggestions: typing filters the options and the arrow keys move a virtual focus through them while focus stays in the input. Enter chooses the focused option and Escape reverts the text.

## Example

```tsx
const Demo = () => (
  <ComboBox name="fruit" defaultInputValue="an">
    <Label>Fruit</Label>
    <Group>
      <Input placeholder="Type a fruit" />
      <Button>▼</Button>
    </Group>
    <Text slot="description">Type to filter, ArrowDown to choose</Text>
    <FieldError />
    <Popover>
      <ListBox>
        <ListBoxItem id="apple">Apple</ListBoxItem>
        <ListBoxItem id="banana">Banana</ListBoxItem>
        <ListBoxItem id="mango">Mango</ListBoxItem>
        <ListBoxItem id="orange">Orange</ListBoxItem>
      </ListBox>
    </Popover>
  </ComboBox>
);
```

### Open on focus

```tsx
const OpenOnFocus = () => (
  <ComboBox aria-label="Fruit" menuTrigger="focus" defaultSelectedKey="banana">
    <Group>
      <Input />
      <Button>▼</Button>
    </Group>
    <Popover>
      <ListBox>
        <ListBoxItem id="apple">Apple</ListBoxItem>
        <ListBoxItem id="banana">Banana</ListBoxItem>
        <ListBoxItem id="mango">Mango</ListBoxItem>
        <ListBoxItem id="orange">Orange</ListBoxItem>
      </ListBox>
    </Popover>
  </ComboBox>
);
```

### Custom value

```tsx
const CustomValue = () => (
  <ComboBox aria-label="Fruit" allowsCustomValue defaultInputValue="Kiwi">
    <Group>
      <Input />
      <Button>▼</Button>
    </Group>
    <Popover>
      <ListBox>
        <ListBoxItem id="apple">Apple</ListBoxItem>
        <ListBoxItem id="banana">Banana</ListBoxItem>
        <ListBoxItem id="mango">Mango</ListBoxItem>
        <ListBoxItem id="orange">Orange</ListBoxItem>
      </ListBox>
    </Popover>
  </ComboBox>
);
```

### Invalid

```tsx
const Invalid = () => (
  <ComboBox aria-label="Fruit" isInvalid isRequired>
    <Group>
      <Input />
      <Button>▼</Button>
    </Group>
    <FieldError />
    <Popover>
      <ListBox>
        <ListBoxItem id="apple">Apple</ListBoxItem>
        <ListBoxItem id="banana">Banana</ListBoxItem>
        <ListBoxItem id="mango">Mango</ListBoxItem>
        <ListBoxItem id="orange">Orange</ListBoxItem>
      </ListBox>
    </Popover>
  </ComboBox>
);
```

### Disabled

```tsx
const Disabled = () => (
  <ComboBox aria-label="Fruit" isDisabled>
    <Group>
      <Input />
      <Button>▼</Button>
    </Group>
    <Popover>
      <ListBox>
        <ListBoxItem id="apple">Apple</ListBoxItem>
        <ListBoxItem id="banana">Banana</ListBoxItem>
        <ListBoxItem id="mango">Mango</ListBoxItem>
        <ListBoxItem id="orange">Orange</ListBoxItem>
      </ListBox>
    </Popover>
  </ComboBox>
);
```

### Token field

```tsx
/** A token field: the chosen options become removable tags above a combo box. */
const TokenField = (): ReactElement => {
  const fruit = ["Apple", "Banana", "Mango", "Orange"];
  const [tokens, setTokens] = useState<string[]>(["Mango"]);
  const [text, setText] = useState("");
  const add = (key: Key | null): void => {
    const name = fruit.find((candidate) => candidate.toLowerCase() === key);
    if (name !== undefined) setTokens((current) => [...new Set([...current, name])]);
    setText("");
  };
  return (
    <div className="flex flex-col">
      <TagGroup
        aria-label="Chosen fruit"
        onRemove={(keys: Set<Key>) =>
          setTokens((current) => current.filter((name) => !keys.has(name.toLowerCase())))
        }
      >
        <TagList>
          {tokens.map((name) => (
            <Tag key={name} id={name.toLowerCase()} textValue={name}>
              {name}
            </Tag>
          ))}
        </TagList>
      </TagGroup>
      <ComboBox
        aria-label="Add fruit"
        selectedKey={null}
        inputValue={text}
        onInputChange={setText}
        onSelectionChange={add}
        disabledKeys={tokens.map((name) => name.toLowerCase())}
      >
        <Input placeholder="Add fruit" />
        <Popover>
          <ListBox>
            {fruit.map((name) => (
              <ListBoxItem key={name} id={name.toLowerCase()}>
                {name}
              </ListBoxItem>
            ))}
          </ListBox>
        </Popover>
      </ComboBox>
    </div>
  );
};

const TokenFieldExample = () => <TokenField />;
```

## Props

| Prop | Type | Default | Description |
| --- | --- | --- | --- |
| `id` | `string` |  | Element id. |
| `items` | `Iterable<unknown>` |  | The options when they come from outside (controlled): they are shown unfiltered. Default: the ListBox's own. |
| `defaultItems` | `Iterable<unknown>` |  | The options (uncontrolled): the combo box filters them. |
| `selectedKey` | `Key \| null` |  | The chosen key (controlled); null for none. |
| `defaultSelectedKey` | `Key \| null` |  | The initially chosen key (uncontrolled). |
| `onSelectionChange` | `(key: Key \| null) => void` |  | Called with the chosen key, or null when the choice is cleared. |
| `inputValue` | `string` |  | The text in the input (controlled). |
| `defaultInputValue` | `string` |  | The initial text (uncontrolled). |
| `onInputChange` | `(value: string) => void` |  | Called with the text as it changes. |
| `onOpenChange` | `(isOpen: boolean, trigger?: "focus" \| "input" \| "manual") => void` |  | Called when the popup opens or closes, with what opened it. |
| `menuTrigger` | `"input" \| "focus" \| "manual"` | `"input"` | What opens the popup: typing, focusing the input, or only the button and arrow keys. |
| `allowsCustomValue` | `boolean` | `false` | The input may hold text that matches no option; it is committed instead of being reverted. |
| `allowsEmptyCollection` | `boolean` | `false` | The popup stays open with no matching option (show an empty state). |
| `defaultFilter` | `(textValue: string, inputValue: string) => boolean` | `contains, ignoring case and accents` | Decides which options match the input. |
| `disabledKeys` | `Iterable<Key>` |  | Options that cannot be chosen; defaults to the ListBox's. |
| `isDisabled` | `boolean` | `false` | Cannot be edited or opened. |
| `isReadOnly` | `boolean` | `false` | Cannot be edited or opened. |
| `isRequired` | `boolean` | `false` | A value is required; an empty one blocks a Form submit. |
| `isInvalid` | `boolean` |  | Marks the field invalid (controlled). |
| `validate` | `(value: { inputValue: string; selectedKey: Key \| null }) => ValidationResult` |  | Returns the error message(s) of an invalid value; nothing or true when valid. |
| `validationBehavior` | `"native" \| "aria"` | `the Form's, else native` | Native holds an error back until the user commits a value or the Form submits, and blocks submit; aria shows it live. |
| `name` | `string` |  | The key of the value in Form's submitted data. |
| `formValue` | `"key" \| "text"` | `"text" with allowsCustomValue, else "key"` | What name submits: the chosen option's key, or the text in the input. |
| `autoFocus` | `boolean` |  | Focus the input on mount. |
| `onFocus` | `(event) => void` |  | Called when the input gains focus. |
| `onBlur` | `(event) => void` |  | Called when the input loses focus. |
| `onFocusChange` | `(isFocused: boolean) => void` |  | Called when the input gains or loses focus. |
| `aria-label` | `string` |  | The name when there is no Label. |
| `aria-labelledby` | `string` |  | Ids of elements that name the field. |
| `aria-describedby` | `string` |  | Ids of elements that describe it. |
| `className` | `string \| (values) => string` |  | Replaces the default utilities. |
| `style` | `CSSProperties \| (values) => CSSProperties` |  | Inline declarations. |
| `children` | `ReactNode` |  | Label, a Group with an Input and a Button, Text slot=description, FieldError, and a Popover holding a literal ListBox: the options are read from it. |

## Render props

| Name | Type | Description |
| --- | --- | --- |
| `isOpen` | `boolean` | The popup is open. |
| `isDisabled` | `boolean` | The combo box is disabled. |
| `isInvalid` | `boolean` | The value is invalid. |
| `isRequired` | `boolean` | A value is required. |
| `isFocused` | `boolean` | The input has focus. |

## Data attributes

| Attribute | Description |
| --- | --- |
| `data-state` | "open" while the popup is open. |
| `data-disabled` | The combo box is disabled. |
| `data-invalid` | The value is invalid. |
| `data-required` | A value is required. |
| `data-focused` | The input has focus. |

## Keyboard

| Key | Action |
| --- | --- |
| A letter | Types into the input and filters the options. |
| ArrowDown / ArrowUp | Opens the popup at the first or last option, then moves the focused option. |
| PageDown / PageUp | Moves the focused option a page. |
| Home / End / ArrowLeft / ArrowRight | Moves the caret and drops the focused option. |
| Enter | Chooses the focused option and closes the popup; with none focused, commits the text. |
| Escape | Closes the popup and reverts the text to the chosen option (or clears it). |

## Accessibility

- Role: combobox
- Accessible name: the Label, or aria-label
- States: expanded, disabled, invalid, required
- The input publishes aria-expanded, aria-controls, aria-autocomplete="list" and aria-activedescendant naming the focused option (published as the `activeDescendant` state); native focus never leaves it.
- The Button is out of the Tab order and named "Show suggestions".
