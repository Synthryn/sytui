import type { ComponentDoc } from "../shared/doc.ts";
import { Button } from "../button/button.ts";
import { FieldError } from "../field-error/field-error.ts";
import { Label } from "../label/label.ts";
import { ListBox } from "../list-box/list-box.ts";
import { ListBoxItem } from "../list-box/list-box-item.ts";
import { Popover } from "../popover/popover.ts";
import { Text } from "../text/text.ts";
import { Select } from "./select.ts";
import { SelectValue } from "./select-value.ts";

// #region demo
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
// #endregion

// #region variant: Invalid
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
// #endregion

// #region variant: Disabled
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
// #endregion

// #region variant: Small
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
// #endregion

export default {
  name: "Select",
  slug: "select",
  group: "Selection",
  description:
    "A labelled choice of one option from a popup list. Enter, Space, a press or ArrowDown opens it, typing on the closed button picks a match, and focus returns to the button when it closes.",
  Demo,
  variants: [
    {
      title: "Invalid",
      Demo: Invalid,
      source: `const Invalid = () => (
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
);`,
    },
    {
      title: "Disabled",
      Demo: Disabled,
      source: `const Disabled = () => (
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
);`,
    },
    {
      title: "Small",
      Demo: Small,
      source: `const Small = () => (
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
);`,
    },
  ],
  props: [
    { name: "id", type: "string", description: "Element id." },
    {
      name: "selectedKey",
      type: "Key | null",
      description: "The selected key (controlled); null for none.",
    },
    {
      name: "defaultSelectedKey",
      type: "Key | null",
      description: "The initially selected key (uncontrolled).",
    },
    {
      name: "onSelectionChange",
      type: "(key: Key | null) => void",
      description: "Called with the chosen key.",
    },
    { name: "isOpen", type: "boolean", description: "Whether the list is open (controlled)." },
    { name: "defaultOpen", type: "boolean", description: "Whether the list starts open." },
    {
      name: "onOpenChange",
      type: "(isOpen: boolean) => void",
      description: "Called when the list opens or closes.",
    },
    {
      name: "placeholder",
      type: "string",
      default: '"Select an item"',
      description: "Shown by SelectValue while nothing is selected.",
    },
    {
      name: "size",
      type: '"sm" | "md" | "lg"',
      default: '"md"',
      description:
        "The height of the trigger Button, which is styled as a field: medium is three rows tall, large five, small one. A className on the Button replaces that styling.",
    },
    { name: "isDisabled", type: "boolean", default: "false", description: "Cannot be opened." },
    {
      name: "isRequired",
      type: "boolean",
      default: "false",
      description: "A choice is required; an empty one blocks a Form submit.",
    },
    { name: "isInvalid", type: "boolean", description: "Marks the select invalid (controlled)." },
    {
      name: "validate",
      type: "(key: Key) => ValidationResult",
      description: "Returns the error message(s) of an invalid choice; nothing or true when valid.",
    },
    {
      name: "validationBehavior",
      type: '"native" | "aria"',
      default: '"native"',
      description:
        "Defaults to the enclosing Form's behavior. Native holds an error back until a choice is made or the Form submits, and blocks submit; aria shows it live.",
    },
    {
      name: "disabledKeys",
      type: "Iterable<Key>",
      description: "Options that cannot be chosen; defaults to the ListBox's.",
    },
    { name: "name", type: "string", description: "The key of the value in Form's submitted data." },
    { name: "autoFocus", type: "boolean", description: "Focus the button on mount." },
    {
      name: "onFocus",
      type: "(event) => void",
      description: "Called when the button gains focus.",
    },
    { name: "onBlur", type: "(event) => void", description: "Called when the button loses focus." },
    {
      name: "onFocusChange",
      type: "(isFocused: boolean) => void",
      description: "Called when the button gains or loses focus.",
    },
    { name: "aria-label", type: "string", description: "The name when there is no Label." },
    {
      name: "aria-labelledby",
      type: "string",
      description: "Ids of elements that name the select.",
    },
    { name: "aria-describedby", type: "string", description: "Ids of elements that describe it." },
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
      type: "ReactNode",
      description:
        "Label, a Button with a SelectValue, Text slot=description, FieldError, and a Popover holding a literal ListBox: the options are read from it.",
    },
  ],
  renderProps: [
    { name: "isOpen", type: "boolean", description: "The list is open." },
    { name: "isDisabled", type: "boolean", description: "The select is disabled." },
    { name: "isInvalid", type: "boolean", description: "The choice is invalid." },
    { name: "isRequired", type: "boolean", description: "A choice is required." },
    { name: "isFocused", type: "boolean", description: "The button has focus." },
  ],
  dataAttributes: [
    { name: "data-state", description: '"open" while the list is open.' },
    { name: "data-disabled", description: "The select is disabled." },
    { name: "data-invalid", description: "The choice is invalid." },
    { name: "data-required", description: "A choice is required." },
    { name: "data-focused", description: "The button has focus." },
  ],
  keys: [
    {
      key: "Enter / Space on the button",
      action: "On the button, opens the list at the selected (else first) option.",
    },
    {
      key: "ArrowDown / ArrowUp",
      action: "On the button, opens the list at the first or last option.",
    },
    {
      key: "A letter",
      action:
        "On the closed button, selects the next option whose text starts with what was typed.",
    },
    {
      key: "Enter / Space in the list",
      action: "In the list, chooses the focused option and closes it.",
    },
    { key: "Escape", action: "Closes the list without choosing and focuses the button." },
  ],
  a11y: {
    role: "combobox",
    name: "the SelectValue text and the Label, or aria-label",
    states: ["expanded", "disabled", "invalid", "required"],
    notes: [
      'The button publishes aria-expanded and aria-haspopup="listbox"; the popup is a listbox named by the Label.',
      "The description and FieldError describe the button.",
    ],
  },
  source: `const Demo = () => (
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
);`,
} satisfies ComponentDoc;
