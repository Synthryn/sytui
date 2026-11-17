# Autocomplete

<!-- Generated from autocomplete.doc.tsx by scripts/docs/components.mjs. Do not edit by hand. -->

Group: Text input. To see it live, run `npm run showcase` and open **Autocomplete**.

A text input that filters a ListBox or Menu beside it and drives it with a virtual focus: the arrow keys move through the items while focus stays in the input. Enter chooses or runs the focused item.

## Example

```tsx
const Demo = () => (
  <Autocomplete defaultInputValue="c">
    <SearchField aria-label="Commands">
      <Input placeholder="Run a command" />
    </SearchField>
    <Menu aria-label="Commands">
      <MenuItem id="cut">Cut</MenuItem>
      <MenuItem id="copy">Copy</MenuItem>
      <MenuItem id="close">Close</MenuItem>
      <MenuItem id="paste">Paste</MenuItem>
    </Menu>
  </Autocomplete>
);
```

### TextField and ListBox

```tsx
const TextFieldAndListBox = () => (
  <Autocomplete defaultInputValue="an">
    <TextField>
      <Label>Fruit</Label>
      <Input />
    </TextField>
    <ListBox aria-label="Fruit">
      <ListBoxItem id="apple">Apple</ListBoxItem>
      <ListBoxItem id="banana">Banana</ListBoxItem>
      <ListBoxItem id="mango">Mango</ListBoxItem>
    </ListBox>
  </Autocomplete>
);
```

## Props

| Prop | Type | Default | Description |
| --- | --- | --- | --- |
| `children` | `ReactNode` |  | A SearchField (or TextField, or a bare Input) and the collection it filters: a ListBox or a Menu. |
| `inputValue` | `string` |  | The text in the input (controlled). |
| `defaultInputValue` | `string` |  | The initial text (uncontrolled). |
| `onInputChange` | `(value: string) => void` |  | Called with the text as it changes. |
| `filter` | `((textValue: string, inputValue: string) => boolean) \| null` | `contains, ignoring case and accents` | Decides which items match the input; null shows every item (the collection filters itself, or loads asynchronously). |

## Keyboard

| Key | Action |
| --- | --- |
| ArrowDown / ArrowUp / PageDown / PageUp | Moves the collection's focused item; focus stays in the input. |
| Enter | Chooses (ListBox) or runs (Menu) the focused item. |
| Home / End / ArrowLeft / ArrowRight | Moves the caret and drops the collection's focused item. |

## Accessibility

- Role: the input's own (searchbox or textbox)
- Accessible name: the input's Label or aria-label
- States: activeDescendant
- The input publishes aria-autocomplete="list" and aria-activedescendant naming the focused item (published as the `activeDescendant` state); native focus never leaves it.
