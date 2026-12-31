import type { ComponentDoc } from "../shared/doc.ts";
import { Input } from "@synthryn/sytui";

// #region demo
const Demo = () => <Input aria-label="Search" placeholder="Type here" />;
// #endregion

// #region variant: Two inputs
const TwoInputs = () => (
  <div className="flex flex-col gap-1">
    <Input aria-label="First" defaultValue="first" />
    <Input aria-label="Second" defaultValue="second" />
  </div>
);
// #endregion

// #region variant: Small
const SmallExample = () => <Input aria-label="Filter" size="small" placeholder="Filter" />;
// #endregion

// #region variant: Invalid
const InvalidExample = () => <Input aria-label="Code" isInvalid defaultValue="abc" />;
// #endregion

// #region variant: Disabled
const DisabledExample = () => <Input aria-label="Account" isDisabled defaultValue="locked" />;
// #endregion

const doc: ComponentDoc = {
  name: "Input",
  slug: "input",
  group: "Text input",
  description:
    "A single-line text input. Inside a TextField or SearchField it takes its value, validation state and name from the field.",
  Demo,
  variants: [
    {
      title: "Two inputs",
      Demo: TwoInputs,
      source: `const TwoInputs = () => (
  <div className="flex flex-col gap-1">
    <Input aria-label="First" defaultValue="first" />
    <Input aria-label="Second" defaultValue="second" />
  </div>
);`,
    },
    {
      title: "Small",
      Demo: SmallExample,
      source: `const SmallExample = () => <Input aria-label="Filter" size="small" placeholder="Filter" />;`,
    },
    {
      title: "Invalid",
      Demo: InvalidExample,
      source: `const InvalidExample = () => <Input aria-label="Code" isInvalid defaultValue="abc" />;`,
    },
    {
      title: "Disabled",
      Demo: DisabledExample,
      source: `const DisabledExample = () => <Input aria-label="Account" isDisabled defaultValue="locked" />;`,
    },
  ],
  props: [
    { name: "value", type: "string", description: "The controlled value." },
    { name: "defaultValue", type: "string", description: "The initial value when uncontrolled." },
    {
      name: "onChange",
      type: "(value: string) => void",
      description: "Called with the edited value.",
    },
    {
      name: "placeholder",
      type: "string",
      description: "Shown while empty; names the input when nothing else does.",
    },
    {
      name: "size",
      type: '"small" | "default" | "large"',
      default: '"default"',
      description:
        "Height: small is one row, default two rows as pixels and three as characters, large three.",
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
      description: "Publishes aria-required.",
    },
    {
      name: "isInvalid",
      type: "boolean",
      default: "false",
      description: "Publishes aria-invalid and styles the error.",
    },
    { name: "autoFocus", type: "boolean", description: "Focuses the input on mount." },
    {
      name: "excludeFromTabOrder",
      type: "boolean",
      description: "Keeps the input off the Tab walk.",
    },
    {
      name: "role",
      type: "string",
      description: "Replaces the textbox role (SearchField sets searchbox).",
    },
    { name: "onFocus", type: "(event) => void", description: "The input gained focus." },
    { name: "onBlur", type: "(event) => void", description: "The input lost focus." },
    { name: "onFocusChange", type: "(isFocused: boolean) => void", description: "Focus changed." },
    {
      name: "onKeyDown",
      type: "(event) => void",
      description:
        "A key went down; the handler owns the key unless it calls continuePropagation().",
    },
    { name: "onKeyUp", type: "(event) => void", description: "A key came up." },
    {
      name: "onHoverStart",
      type: "(event) => void",
      description: "The pointer entered the input.",
    },
    { name: "onHoverEnd", type: "(event) => void", description: "The pointer left the input." },
    { name: "onHoverChange", type: "(isHovering: boolean) => void", description: "Hover changed." },
    {
      name: "onSelectionChange",
      type: "({ cursor, selectionStart, selectionEnd }) => void",
      description: "The caret or selection moved.",
    },
    { name: "slot", type: "string | null", description: "Names the slot of InputContext to read." },
    { name: "id", type: "string", description: "Element id." },
    { name: "aria-label", type: "string", description: "Names the input." },
    { name: "aria-labelledby", type: "string", description: "Id of an element naming the input." },
    {
      name: "aria-describedby",
      type: "string",
      description: "Id of an element describing the input.",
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
      default: "bordered, focus and invalid tinted",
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
    { name: "data-hovered", description: "Present while the pointer is over it." },
    { name: "data-focused", description: "Present while focused." },
    { name: "data-focus-visible", description: "Present while focused by keyboard." },
    { name: "data-disabled", description: "Present while disabled." },
    { name: "data-invalid", description: "Present while invalid." },
  ],
  keys: [
    { key: "Left / Right / Home / End", action: "Moves the caret." },
    { key: "Backspace / Delete", action: "Removes text." },
    { key: "Shift + arrows", action: "Extends the selection." },
  ],
  a11y: {
    role: "textbox",
    name: "aria-label, aria-labelledby, else the placeholder",
    states: ["disabled", "value"],
    notes: ["Invalid, read-only and required are published as aria-* props only."],
  },
  source: `const Demo = () => <Input aria-label="Search" placeholder="Type here" />;`,
};

export default doc;
