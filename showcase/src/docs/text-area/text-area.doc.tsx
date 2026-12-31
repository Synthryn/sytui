import type { ComponentDoc } from "../shared/doc.ts";
import { Label, TextArea, TextField } from "@synthryn/sytui";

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
  <div className="flex flex-col gap-1">
    <TextField aria-label="First" defaultValue="first">
      <TextArea />
    </TextField>
    <TextField aria-label="Second" defaultValue="second">
      <TextArea />
    </TextField>
  </div>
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

const doc: ComponentDoc = {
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
  <div className="flex flex-col gap-1">
    <TextField aria-label="First" defaultValue="first">
      <TextArea />
    </TextField>
    <TextField aria-label="Second" defaultValue="second">
      <TextArea />
    </TextField>
  </div>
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
    {
      name: "size",
      type: '"small" | "default" | "large"',
      default: '"default"',
      description: "The height of the box while the text fits one line.",
    },
    { name: "isRequired", type: "boolean", default: "false", description: "Needs a value." },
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
      name: "wordWrap",
      type: "boolean",
      description:
        "Lines break before whole words; false breaks every line at the edge of the box. Default true.",
    },
    {
      name: "type",
      type: '"text" | "password"',
      description:
        "password draws bullets and keeps the value out of copies and the accessibility tree.",
    },
    {
      name: "maxLength",
      type: "number",
      description:
        "The most UTF-16 units typing and pasting can make the value; a longer value set by the app stays.",
    },
    {
      name: "onWheel",
      type: "(event: DirectWheelEvent) => void",
      description: "A wheel report over the field, which claims it; call event.scroll to scroll.",
    },
    {
      name: "onPaste",
      type: "(event: DirectPasteEvent) => void",
      description:
        "The whole pasted text before it is inserted; preventDefault() takes the paste over.",
    },
    {
      name: "onInputCut",
      type: "(event: DirectInputCutEvent) => void",
      description:
        "Part of a paste or insertion did not fit; preventDefault() withholds the default notice.",
    },
    {
      name: "rawPaste",
      type: "boolean",
      description:
        "Keeps pasted line ends and control characters as they arrive. Pasted bytes are untrusted.",
    },
    {
      name: "className",
      type: "string | (values) => string",
      default: "bordered, three lines high",
      description:
        "A string adds to the default utilities; a function replaces them. Give it a height to change the visible lines.",
    },
    {
      name: "style",
      type: "CSSProperties | (values) => CSSProperties",
      description: "Inline declarations.",
    },
    {
      name: "children",
      type: "ReactNode | (values) => ReactNode",
      description: "Ignored; a text input draws no children.",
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
};

export default doc;
