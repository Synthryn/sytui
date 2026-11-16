import type { ComponentDoc } from "../shared/doc.ts";
import { Button } from "../button/button.ts";
import { ListBox } from "../list-box/list-box.ts";
import { ListBoxItem } from "../list-box/list-box-item.ts";
import { Popover } from "../popover/popover.ts";
import { Select } from "./select.ts";
import { SelectValue } from "./select-value.ts";

// #region demo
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
// #endregion

// #region variant: Placeholder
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
// #endregion

export default {
  name: "SelectValue",
  slug: "select-value",
  group: "Selection",
  description:
    "The selected option of the enclosing Select, or its placeholder. Put it inside the trigger Button.",
  Demo,
  variants: [
    {
      title: "Placeholder",
      Demo: Placeholder,
      source: `const Placeholder = () => (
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
);`,
    },
  ],
  props: [
    { name: "id", type: "string", description: "Element id." },
    {
      name: "placeholder",
      type: "string",
      description: "Shown while nothing is selected; Select's placeholder supplies it.",
    },
    {
      name: "className",
      type: "string | (values) => string",
      description: "Replaces the default utilities.",
    },
    {
      name: "style",
      type: "CSSProperties | (values) => CSSProperties",
      description: "Inline declarations.",
    },
    {
      name: "children",
      type: "ReactNode | (values) => ReactNode",
      description: "Replaces the selected option's content; a function receives the selection.",
    },
  ],
  renderProps: [
    { name: "selectedItem", type: "Node | null", description: "The selected option's node." },
    { name: "selectedText", type: "string", description: "The selected option's text." },
    {
      name: "isEmpty",
      type: "boolean",
      description: "Nothing is selected: the placeholder shows.",
    },
  ],
  dataAttributes: [{ name: "data-empty", description: "Nothing is selected." }],
  keys: [],
  a11y: {
    role: "none",
    name: "its text names the Select's button",
    states: [],
    notes: ["The button's accessible name starts with this text."],
  },
  source: `const Demo = () => (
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
);`,
} satisfies ComponentDoc;
