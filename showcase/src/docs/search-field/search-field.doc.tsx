import type { ComponentDoc } from "../shared/doc.ts";
import { Button, Group, Icon, Input, Label, SearchField } from "@synthryn/sytui";

// #region demo
const Demo = () => (
  <SearchField defaultValue="kitty" onSubmit={() => undefined}>
    {({ isEmpty }) => (
      <>
        <Label>Search</Label>
        <Group>
          <Icon name="search" className="mr-[8px] text-muted-foreground" />
          <Input placeholder="Find a component" />
          {isEmpty ? null : (
            <Button>
              <Icon name="close" />
            </Button>
          )}
        </Group>
      </>
    )}
  </SearchField>
);
// #endregion

// #region variant: Empty
const EmptyExample = () => (
  <SearchField aria-label="Search">
    <Group>
      <Icon name="search" className="mr-[8px] text-muted-foreground" />
      <Input placeholder="Find a component" />
    </Group>
  </SearchField>
);
// #endregion

// #region variant: Disabled and invalid
const DisabledAndInvalid = () => (
  <SearchField aria-label="Search" isDisabled isInvalid isReadOnly isRequired>
    <Input />
  </SearchField>
);
// #endregion

const doc: ComponentDoc = {
  name: "SearchField",
  slug: "search-field",
  group: "Text input",
  description:
    "A text field for queries: Escape clears it, Enter submits it and a Button inside it empties it.",
  Demo,
  variants: [
    {
      title: "Empty",
      Demo: EmptyExample,
      source: `const EmptyExample = () => (
  <SearchField aria-label="Search">
    <Group>
      <Icon name="search" className="mr-[8px] text-muted-foreground" />
      <Input placeholder="Find a component" />
    </Group>
  </SearchField>
);`,
    },
    {
      title: "Disabled and invalid",
      Demo: DisabledAndInvalid,
      source: `const DisabledAndInvalid = () => (
  <SearchField aria-label="Search" isDisabled isInvalid isReadOnly isRequired>
    <Input />
  </SearchField>
);`,
    },
  ],
  props: [
    { name: "value", type: "string", description: "The controlled value." },
    { name: "defaultValue", type: "string", description: "The initial value when uncontrolled." },
    {
      name: "onChange",
      type: "(value: string) => void",
      description: "Called with the edited or cleared value.",
    },
    {
      name: "onSubmit",
      type: "(value: string) => void",
      description: "Called with the value when Enter is pressed.",
    },
    {
      name: "onClear",
      type: "() => void",
      description: "Called when Escape or the clear Button emptied the value.",
    },
    {
      name: "name",
      type: "string",
      description: "The key of the value in the data a Form submits.",
    },
    {
      name: "isDisabled",
      type: "boolean",
      default: "false",
      description: "Blocks editing, clearing, focus and events.",
    },
    {
      name: "isReadOnly",
      type: "boolean",
      default: "false",
      description: "Keeps the value focusable but neither editable nor clearable.",
    },
    {
      name: "isRequired",
      type: "boolean",
      default: "false",
      description: "An empty value is invalid when native validation judges it.",
    },
    {
      name: "isInvalid",
      type: "boolean",
      description: "Marks the field invalid regardless of validate.",
    },
    {
      name: "validate",
      type: "(value: string) => string | string[] | true | null | undefined",
      description: "Returns the error message(s) of an invalid value.",
    },
    {
      name: "validationBehavior",
      type: '"native" | "aria"',
      default: '"native" (the Form default)',
      description: "Native holds errors until blur, Enter or submit; aria shows them live.",
    },
    { name: "autoFocus", type: "boolean", description: "Focuses the input on mount." },
    {
      name: "slot",
      type: "string | null",
      description: "Names the slot of SearchFieldContext to read.",
    },
    {
      name: "className",
      type: "string | (values) => string",
      default: '"flex-col"',
      description: "A string adds to the default utilities; a function replaces them.",
    },
    {
      name: "style",
      type: "CSSProperties | (values) => CSSProperties",
      description: "Inline declarations.",
    },
    {
      name: "children",
      type: "ReactNode | (values) => ReactNode",
      description:
        "Label, Input, a Button that clears, description and FieldError; a function receives isEmpty.",
    },
    { name: "ref", type: "Ref<DirectHandle>", description: "The field's root element." },
  ],
  renderProps: [
    { name: "isEmpty", type: "boolean", description: "The value is empty." },
    { name: "isDisabled", type: "boolean", description: "The field is disabled." },
    { name: "isInvalid", type: "boolean", description: "The field shows an error." },
    { name: "isReadOnly", type: "boolean", description: "The field is read-only." },
    { name: "isRequired", type: "boolean", description: "The field is required." },
  ],
  dataAttributes: [
    { name: "data-empty", description: "Present while the value is empty." },
    { name: "data-disabled", description: "Present while disabled." },
    { name: "data-invalid", description: "Present while an error shows." },
    { name: "data-readonly", description: "Present while read-only." },
    { name: "data-required", description: "Present while required." },
  ],
  keys: [
    {
      key: "Escape",
      action: "Clears a non-empty value; on an empty one it travels on to ancestors.",
    },
    {
      key: "Enter",
      action: "Calls onSubmit with the value; without onSubmit it submits the enclosing Form.",
    },
    { key: "Press the clear Button", action: "Clears the value and returns focus to the input." },
  ],
  a11y: {
    role: "searchbox",
    name: "its Label, else aria-label, else the placeholder",
    states: ["disabled", "value"],
    notes: [
      "A Button inside the field clears it through ButtonContext: it is named Clear search, Tab skips it and Escape clears from the keyboard.",
      "Render the clear Button only while isEmpty is false; the field does not hide it.",
      "Invalid, read-only and required are published as aria-* props only.",
    ],
  },
  source: `const Demo = () => (
  <SearchField defaultValue="kitty" onSubmit={() => undefined}>
    {({ isEmpty }) => (
      <>
        <Label>Search</Label>
        <Group>
          <Icon name="search" className="mr-[8px] text-muted-foreground" />
          <Input placeholder="Find a component" />
          {isEmpty ? null : (
            <Button>
              <Icon name="close" />
            </Button>
          )}
        </Group>
      </>
    )}
  </SearchField>
);`,
};

export default doc;
