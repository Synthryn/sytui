import type { ComponentDoc } from "../shared/doc.ts";
import {
  Autocomplete,
  Input,
  Label,
  ListBox,
  ListBoxItem,
  Menu,
  MenuItem,
  SearchField,
  TextField,
} from "@synthryn/sytui";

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

const doc: ComponentDoc = {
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
    {
      name: "autoFocusFirst",
      type: "boolean",
      default: "false",
      description:
        "Focuses the first enabled item on mount and after each change of the input, so Enter runs it; by default no item is focused until an arrow key.",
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
};

export default doc;
