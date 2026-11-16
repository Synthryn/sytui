import { useState, type ReactElement } from "react";
import type { Key } from "react-stately";
import type { ComponentDoc } from "../shared/doc.ts";
import { Button } from "../button/button.ts";
import { FieldError } from "../field-error/field-error.ts";
import { Group } from "../group/group.ts";
import { Label } from "../label/label.ts";
import { ListBox } from "../list-box/list-box.ts";
import { ListBoxItem } from "../list-box/list-box-item.ts";
import { Popover } from "../popover/popover.ts";
import { Tag } from "../tag-group/tag.ts";
import { TagGroup } from "../tag-group/tag-group.ts";
import { TagList } from "../tag-group/tag-list.ts";
import { Text } from "../text/text.ts";
import { Input } from "../text-field/input.ts";
import { ComboBox } from "./combo-box.ts";

// #region demo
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
// #endregion

// #region variant: Open on focus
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
// #endregion

// #region variant: Custom value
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
// #endregion

// #region variant: Invalid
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
// #endregion

// #region variant: Disabled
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
// #endregion

// #region variant: Token field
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
    <view className="flex flex-col">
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
    </view>
  );
};

const TokenFieldExample = () => <TokenField />;
// #endregion

export default {
  name: "ComboBox",
  slug: "combo-box",
  group: "Text input",
  description:
    "A text input with a popup list of suggestions: typing filters the options and the arrow keys move a virtual focus through them while focus stays in the input. Enter chooses the focused option and Escape reverts the text.",
  Demo,
  variants: [
    {
      title: "Open on focus",
      Demo: OpenOnFocus,
      source: `const OpenOnFocus = () => (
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
);`,
    },
    {
      title: "Custom value",
      Demo: CustomValue,
      source: `const CustomValue = () => (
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
);`,
    },
    {
      title: "Invalid",
      Demo: Invalid,
      source: `const Invalid = () => (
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
);`,
    },
    {
      title: "Disabled",
      Demo: Disabled,
      source: `const Disabled = () => (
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
);`,
    },
    {
      title: "Token field",
      Demo: TokenFieldExample,
      source: `/** A token field: the chosen options become removable tags above a combo box. */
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
    <view className="flex flex-col">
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
    </view>
  );
};

const TokenFieldExample = () => <TokenField />;`,
    },
  ],
  props: [
    { name: "id", type: "string", description: "Element id." },
    {
      name: "items",
      type: "Iterable<unknown>",
      description:
        "The options when they come from outside (controlled): they are shown unfiltered. Default: the ListBox's own.",
    },
    {
      name: "defaultItems",
      type: "Iterable<unknown>",
      description: "The options (uncontrolled): the combo box filters them.",
    },
    {
      name: "selectedKey",
      type: "Key | null",
      description: "The chosen key (controlled); null for none.",
    },
    {
      name: "defaultSelectedKey",
      type: "Key | null",
      description: "The initially chosen key (uncontrolled).",
    },
    {
      name: "onSelectionChange",
      type: "(key: Key | null) => void",
      description: "Called with the chosen key, or null when the choice is cleared.",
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
      name: "onOpenChange",
      type: '(isOpen: boolean, trigger?: "focus" | "input" | "manual") => void',
      description: "Called when the popup opens or closes, with what opened it.",
    },
    {
      name: "menuTrigger",
      type: '"input" | "focus" | "manual"',
      default: '"input"',
      description:
        "What opens the popup: typing, focusing the input, or only the button and arrow keys.",
    },
    {
      name: "allowsCustomValue",
      type: "boolean",
      default: "false",
      description:
        "The input may hold text that matches no option; it is committed instead of being reverted.",
    },
    {
      name: "allowsEmptyCollection",
      type: "boolean",
      default: "false",
      description: "The popup stays open with no matching option (show an empty state).",
    },
    {
      name: "defaultFilter",
      type: "(textValue: string, inputValue: string) => boolean",
      default: "contains, ignoring case and accents",
      description: "Decides which options match the input.",
    },
    {
      name: "disabledKeys",
      type: "Iterable<Key>",
      description: "Options that cannot be chosen; defaults to the ListBox's.",
    },
    {
      name: "isDisabled",
      type: "boolean",
      default: "false",
      description: "Cannot be edited or opened.",
    },
    {
      name: "isReadOnly",
      type: "boolean",
      default: "false",
      description: "Cannot be edited or opened.",
    },
    {
      name: "isRequired",
      type: "boolean",
      default: "false",
      description: "A value is required; an empty one blocks a Form submit.",
    },
    { name: "isInvalid", type: "boolean", description: "Marks the field invalid (controlled)." },
    {
      name: "validate",
      type: "(value: { inputValue: string; selectedKey: Key | null }) => ValidationResult",
      description: "Returns the error message(s) of an invalid value; nothing or true when valid.",
    },
    {
      name: "validationBehavior",
      type: '"native" | "aria"',
      default: "the Form's, else native",
      description:
        "Native holds an error back until the user commits a value or the Form submits, and blocks submit; aria shows it live.",
    },
    { name: "name", type: "string", description: "The key of the value in Form's submitted data." },
    {
      name: "formValue",
      type: '"key" | "text"',
      default: '"text" with allowsCustomValue, else "key"',
      description: "What name submits: the chosen option's key, or the text in the input.",
    },
    { name: "autoFocus", type: "boolean", description: "Focus the input on mount." },
    { name: "onFocus", type: "(event) => void", description: "Called when the input gains focus." },
    { name: "onBlur", type: "(event) => void", description: "Called when the input loses focus." },
    {
      name: "onFocusChange",
      type: "(isFocused: boolean) => void",
      description: "Called when the input gains or loses focus.",
    },
    { name: "aria-label", type: "string", description: "The name when there is no Label." },
    {
      name: "aria-labelledby",
      type: "string",
      description: "Ids of elements that name the field.",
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
        "Label, a Group with an Input and a Button, Text slot=description, FieldError, and a Popover holding a literal ListBox: the options are read from it.",
    },
  ],
  renderProps: [
    { name: "isOpen", type: "boolean", description: "The popup is open." },
    { name: "isDisabled", type: "boolean", description: "The combo box is disabled." },
    { name: "isInvalid", type: "boolean", description: "The value is invalid." },
    { name: "isRequired", type: "boolean", description: "A value is required." },
    { name: "isFocused", type: "boolean", description: "The input has focus." },
  ],
  dataAttributes: [
    { name: "data-state", description: '"open" while the popup is open.' },
    { name: "data-disabled", description: "The combo box is disabled." },
    { name: "data-invalid", description: "The value is invalid." },
    { name: "data-required", description: "A value is required." },
    { name: "data-focused", description: "The input has focus." },
  ],
  keys: [
    { key: "A letter", action: "Types into the input and filters the options." },
    {
      key: "ArrowDown / ArrowUp",
      action: "Opens the popup at the first or last option, then moves the focused option.",
    },
    { key: "PageDown / PageUp", action: "Moves the focused option a page." },
    {
      key: "Home / End / ArrowLeft / ArrowRight",
      action: "Moves the caret and drops the focused option.",
    },
    {
      key: "Enter",
      action:
        "Chooses the focused option and closes the popup; with none focused, commits the text.",
    },
    {
      key: "Escape",
      action: "Closes the popup and reverts the text to the chosen option (or clears it).",
    },
  ],
  a11y: {
    role: "combobox",
    name: "the Label, or aria-label",
    states: ["expanded", "disabled", "invalid", "required"],
    notes: [
      'The input publishes aria-expanded, aria-controls, aria-autocomplete="list" and aria-activedescendant naming the focused option (published as the `activeDescendant` state); native focus never leaves it.',
      'The Button is out of the Tab order and named "Show suggestions".',
    ],
  },
  source: `const Demo = () => (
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
);`,
} satisfies ComponentDoc;
