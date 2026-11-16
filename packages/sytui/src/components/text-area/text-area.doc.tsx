import type { ComponentDoc } from "../shared/doc.ts";
import { Label } from "../label/label.ts";
import { TextField } from "../text-field/text-field.ts";
import { TextArea } from "./text-area.ts";

// #region demo
const Demo = () => (
  <TextField defaultValue={"First line\nSecond line"}>
    <Label>Notes</Label>
    <TextArea />
  </TextField>
);
// #endregion

// #region variant: Two fields
const TwoFields = () => (
  <view className="flex flex-col gap-1">
    <TextField aria-label="First" defaultValue="first">
      <TextArea />
    </TextField>
    <TextField aria-label="Second" defaultValue="second">
      <TextArea />
    </TextField>
  </view>
);
// #endregion

// #region variant: Invalid
const InvalidExample = () => (
  <TextField isInvalid defaultValue="too short">
    <Label>Bio</Label>
    <TextArea />
  </TextField>
);
// #endregion

// #region variant: Disabled
const DisabledExample = () => (
  <TextField isDisabled defaultValue="locked">
    <Label>Log</Label>
    <TextArea />
  </TextField>
);
// #endregion

export default {
  name: "TextArea",
  slug: "text-area",
  group: "Text input",
  description:
    "A multi-line text input for a TextField: Enter inserts a newline and Up and Down move the caret between lines.",
  Demo,
  variants: [
    {
      title: "Two fields",
      Demo: TwoFields,
      source: `const TwoFields = () => (
  <view className="flex flex-col gap-1">
    <TextField aria-label="First" defaultValue="first">
      <TextArea />
    </TextField>
    <TextField aria-label="Second" defaultValue="second">
      <TextArea />
    </TextField>
  </view>
);`,
    },
    {
      title: "Invalid",
      Demo: InvalidExample,
      source: `const InvalidExample = () => (
  <TextField isInvalid defaultValue="too short">
    <Label>Bio</Label>
    <TextArea />
  </TextField>
);`,
    },
    {
      title: "Disabled",
      Demo: DisabledExample,
      source: `const DisabledExample = () => (
  <TextField isDisabled defaultValue="locked">
    <Label>Log</Label>
    <TextArea />
  </TextField>
);`,
    },
  ],
  props: [
    { name: "value", type: "string", description: "The controlled value." },
    { name: "defaultValue", type: "string", description: "The initial value when uncontrolled." },
    {
      name: "onChange",
      type: "(value: string) => void",
      description: "Called with the edited value, newlines included.",
    },
    { name: "placeholder", type: "string", description: "Shown while empty." },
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
      name: "isInvalid",
      type: "boolean",
      default: "false",
      description: "Publishes aria-invalid and styles the error.",
    },
    { name: "autoFocus", type: "boolean", description: "Focuses the input on mount." },
    {
      name: "onSelectionChange",
      type: "({ cursor, selectionStart, selectionEnd }) => void",
      description: "The caret or selection moved.",
    },
    {
      name: "className",
      type: "string | (values) => string",
      default: "bordered, three lines high",
      description: "Replaces the default utilities; give it a height to change the visible lines.",
    },
    {
      name: "style",
      type: "CSSProperties | (values) => CSSProperties",
      description: "Inline declarations.",
    },
    {
      name: "children",
      type: "ReactNode | (values) => ReactNode",
      description: "Unused by a text input; accepted for the shared render-prop shape.",
    },
    { name: "ref", type: "Ref<DirectHandle>", description: "The input's host element." },
  ],
  renderProps: [
    { name: "isHovered", type: "boolean", description: "The pointer is over the input." },
    { name: "isFocused", type: "boolean", description: "The input has focus." },
    { name: "isFocusVisible", type: "boolean", description: "The input has focus by keyboard." },
    { name: "isDisabled", type: "boolean", description: "The input is disabled." },
    { name: "isInvalid", type: "boolean", description: "The input is invalid." },
  ],
  dataAttributes: [
    { name: "data-focused", description: "Present while focused." },
    { name: "data-focus-visible", description: "Present while focused by keyboard." },
    { name: "data-disabled", description: "Present while disabled." },
    { name: "data-invalid", description: "Present while invalid." },
  ],
  keys: [
    { key: "Enter", action: "Inserts a newline (it never submits a Form)." },
    { key: "Up / Down", action: "Moves the caret between lines." },
    { key: "Left / Right / Home / End", action: "Moves the caret." },
  ],
  a11y: {
    role: "textbox",
    name: "its Label, else aria-label, else the placeholder",
    states: ["disabled", "value"],
    notes: ["Invalid, read-only and required are published as aria-* props only."],
  },
  source: `const Demo = () => (
  <TextField defaultValue={"First line\\nSecond line"}>
    <Label>Notes</Label>
    <TextArea />
  </TextField>
);`,
} satisfies ComponentDoc;
