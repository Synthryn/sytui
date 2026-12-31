import type { ComponentDoc } from "../shared/doc.ts";
import { useState } from "react";
import { Button, FieldError, Input, Label, Text, TextField } from "@synthryn/sytui";
import { fieldAxes } from "./text-field.axes.tsx";

// #region demo
const Demo = () => (
  <TextField
    name="email"
    isRequired
    validate={(value) => (value.includes("@") ? null : "Enter an email address")}
  >
    <Label>Email</Label>
    <Input placeholder="you@example.com" />
    <Text slot="description">We never share it</Text>
    <FieldError />
  </TextField>
);
// #endregion

// #region variant: Invalid and required
const InvalidAndRequired = () => (
  <TextField isRequired isInvalid defaultValue="abc">
    <Label>Code</Label>
    <Input />
    <Text slot="errorMessage">Use four digits</Text>
  </TextField>
);
// #endregion

// #region variant: Password
const Password = () => {
  const [shown, setShown] = useState(false);
  return (
    <div className="flex items-end gap-2">
      <TextField type={shown ? "text" : "password"} defaultValue="correct horse">
        <Label>Password</Label>
        <Input />
      </TextField>
      <Button variant="secondary" onPress={() => setShown(!shown)}>
        {shown ? "Hide" : "Show"}
      </Button>
    </div>
  );
};
// #endregion

// #region variant: Disabled
const DisabledExample = () => (
  <TextField isDisabled defaultValue="locked">
    <Label>Account</Label>
    <Input />
  </TextField>
);
// #endregion

// #region variant: Read-only
const ReadOnly = () => (
  <TextField isReadOnly defaultValue="kitty">
    <Label>Terminal</Label>
    <Input />
  </TextField>
);
// #endregion

// #region variant: States
const StatesExample = () => (
  <div className="flex flex-col gap-4">
    <TextField defaultValue="kitty">
      <Label>Default</Label>
      <Input />
    </TextField>
    <TextField defaultValue="kitty" isReadOnly>
      <Label>Read-only</Label>
      <Input />
    </TextField>
    <TextField defaultValue="kitty" isDisabled>
      <Label>Disabled</Label>
      <Input />
    </TextField>
    <TextField defaultValue="kitty" isRequired>
      <Label>Required</Label>
      <Input />
    </TextField>
    <TextField defaultValue="kitty" isInvalid>
      <Label>Invalid</Label>
      <Input />
    </TextField>
  </div>
);
// #endregion

const doc: ComponentDoc = {
  name: "TextField",
  slug: "text-field",
  group: "Text input",
  description:
    "A labelled single-line text entry that composes Label, Input, a description and FieldError. Enter submits the enclosing Form.",
  Demo,
  axes: fieldAxes,
  variants: [
    {
      title: "States",
      Demo: StatesExample,
      source: `const StatesExample = () => (
  <div className="flex flex-col gap-4">
    <TextField defaultValue="kitty">
      <Label>Default</Label>
      <Input />
    </TextField>
    <TextField defaultValue="kitty" isReadOnly>
      <Label>Read-only</Label>
      <Input />
    </TextField>
    <TextField defaultValue="kitty" isDisabled>
      <Label>Disabled</Label>
      <Input />
    </TextField>
    <TextField defaultValue="kitty" isRequired>
      <Label>Required</Label>
      <Input />
    </TextField>
    <TextField defaultValue="kitty" isInvalid>
      <Label>Invalid</Label>
      <Input />
    </TextField>
  </div>
);`,
    },
    {
      title: "Invalid and required",
      Demo: InvalidAndRequired,
      source: `const InvalidAndRequired = () => (
  <TextField isRequired isInvalid defaultValue="abc">
    <Label>Code</Label>
    <Input />
    <Text slot="errorMessage">Use four digits</Text>
  </TextField>
);`,
    },
    {
      title: "Password",
      Demo: () => <Password />,
      source: `const Password = () => {
  const [shown, setShown] = useState(false);
  return (
    <div className="flex items-end gap-2">
      <TextField type={shown ? "text" : "password"} defaultValue="correct horse">
        <Label>Password</Label>
        <Input />
      </TextField>
      <Button variant="secondary" onPress={() => setShown(!shown)}>
        {shown ? "Hide" : "Show"}
      </Button>
    </div>
  );
};`,
    },
    {
      title: "Disabled",
      Demo: DisabledExample,
      source: `const DisabledExample = () => (
  <TextField isDisabled defaultValue="locked">
    <Label>Account</Label>
    <Input />
  </TextField>
);`,
    },
    {
      title: "Read-only",
      Demo: ReadOnly,
      source: `const ReadOnly = () => (
  <TextField isReadOnly defaultValue="kitty">
    <Label>Terminal</Label>
    <Input />
  </TextField>
);`,
    },
  ],
  props: [
    {
      name: "type",
      type: '"text" | "password"',
      default: '"text"',
      description:
        "password draws a bullet for each character and gives the value to onChange and the form only.",
    },
    { name: "value", type: "string", description: "The controlled value." },
    { name: "defaultValue", type: "string", description: "The initial value when uncontrolled." },
    {
      name: "onChange",
      type: "(value: string) => void",
      description: "Called with the edited value.",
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
      description: "Blocks editing, focus and events.",
    },
    {
      name: "isReadOnly",
      type: "boolean",
      default: "false",
      description: "Keeps the value focusable but not editable.",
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
      description:
        "Native holds errors until blur, Enter or submit and blocks an invalid submit; aria shows them live.",
    },
    { name: "autoFocus", type: "boolean", description: "Focuses the input on mount." },
    {
      name: "excludeFromTabOrder",
      type: "boolean",
      description: "Keeps the input off the Tab walk.",
    },
    { name: "onFocus", type: "(event) => void", description: "The input gained focus." },
    { name: "onBlur", type: "(event) => void", description: "The input lost focus." },
    { name: "onFocusChange", type: "(isFocused: boolean) => void", description: "Focus changed." },
    { name: "onKeyDown", type: "(event) => void", description: "A key went down in the input." },
    { name: "onKeyUp", type: "(event) => void", description: "A key came up in the input." },
    { name: "aria-label", type: "string", description: "Names the input when there is no Label." },
    { name: "aria-labelledby", type: "string", description: "Id of an element naming the input." },
    {
      name: "aria-describedby",
      type: "string",
      description: "Id of an element describing the input.",
    },
    {
      name: "slot",
      type: "string | null",
      description: "Names the slot of TextFieldContext to read.",
    },
    { name: "id", type: "string", description: "Element id of the field." },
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
      description: "Label, Input, Text slot=description and FieldError.",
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
    { key: "Enter", action: "Commits the value and submits the enclosing Form." },
    { key: "Left / Right / Home / End", action: "Moves the caret." },
    { key: "Backspace / Delete", action: "Removes text." },
  ],
  a11y: {
    role: "textbox",
    name: "its Label, else aria-label, else the placeholder",
    states: ["disabled", "value"],
    notes: [
      "The description and the error message describe the input (aria-describedby).",
      "Invalid, read-only and required are published as aria-invalid, aria-readonly and aria-required; the accessibility tree carries no state key for them.",
      'With type="password" the value is not published; linear mode says "hidden".',
    ],
  },
  source: `const Demo = () => (
  <TextField
    name="email"
    isRequired
    validate={(value) => (value.includes("@") ? null : "Enter an email address")}
  >
    <Label>Email</Label>
    <Input placeholder="you@example.com" />
    <Text slot="description">We never share it</Text>
    <FieldError />
  </TextField>
);`,
};

export default doc;
