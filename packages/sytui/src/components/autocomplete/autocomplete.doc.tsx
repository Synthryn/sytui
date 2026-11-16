import type { ComponentDoc } from "../shared/doc.ts";
import { Label } from "../label/label.ts";
import { ListBox } from "../list-box/list-box.ts";
import { ListBoxItem } from "../list-box/list-box-item.ts";
import { Menu } from "../menu/menu.ts";
import { MenuItem } from "../menu/menu-item.ts";
import { SearchField } from "../search-field/search-field.ts";
import { Input } from "../text-field/input.ts";
import { TextField } from "../text-field/text-field.ts";
import { Autocomplete } from "./autocomplete.ts";

// #region demo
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
// #endregion

// #region variant: TextField and ListBox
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
// #endregion

export default {
  name: "Autocomplete",
  slug: "autocomplete",
  group: "Text input",
  description:
    "A text input that filters a ListBox or Menu beside it and drives it with a virtual focus: the arrow keys move through the items while focus stays in the input. Enter chooses or runs the focused item.",
  Demo,
  variants: [
    {
      title: "TextField and ListBox",
      Demo: TextFieldAndListBox,
      source: `const TextFieldAndListBox = () => (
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
);`,
    },
  ],
  props: [
    {
      name: "children",
      type: "ReactNode",
      description:
        "A SearchField (or TextField, or a bare Input) and the collection it filters: a ListBox or a Menu.",
    },
    { name: "inputValue", type: "string", description: "The text in the input (controlled)." },
    {
      name: "defaultInputValue",
      type: "string",
      description: "The initial text (uncontrolled).",
    },
    {
      name: "onInputChange",
      type: "(value: string) => void",
      description: "Called with the text as it changes.",
    },
    {
      name: "filter",
      type: "((textValue: string, inputValue: string) => boolean) | null",
      default: "contains, ignoring case and accents",
      description:
        "Decides which items match the input; null shows every item (the collection filters itself, or loads asynchronously).",
    },
  ],
  renderProps: [],
  dataAttributes: [],
  keys: [
    {
      key: "ArrowDown / ArrowUp / PageDown / PageUp",
      action: "Moves the collection's focused item; focus stays in the input.",
    },
    { key: "Enter", action: "Chooses (ListBox) or runs (Menu) the focused item." },
    {
      key: "Home / End / ArrowLeft / ArrowRight",
      action: "Moves the caret and drops the collection's focused item.",
    },
  ],
  a11y: {
    role: "the input's own (searchbox or textbox)",
    name: "the input's Label or aria-label",
    states: ["activeDescendant"],
    notes: [
      'The input publishes aria-autocomplete="list" and aria-activedescendant naming the focused item (published as the `activeDescendant` state); native focus never leaves it.',
    ],
  },
  source: `const Demo = () => (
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
);`,
} satisfies ComponentDoc;
