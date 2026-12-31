import type { ComponentDoc } from "../shared/doc.ts";
import { Checkbox } from "@synthryn/sytui";

// #region demo
const Demo = () => (
  <div className="flex flex-col gap-[8px]">
    <Checkbox defaultSelected>Subscribe to updates</Checkbox>
    <Checkbox>Accept the terms</Checkbox>
  </div>
);
// #endregion

// #region variant: Indeterminate
const Indeterminate = () => <Checkbox isIndeterminate>Select all</Checkbox>;
// #endregion

// #region variant: Disabled and invalid
const DisabledAndInvalid = () => (
  <div className="flex flex-col gap-[8px]">
    <Checkbox isDisabled>Unavailable</Checkbox>
    <Checkbox isInvalid>Required consent</Checkbox>
  </div>
);
// #endregion

// #region variant: Read only and required
const ReadOnlyAndRequired = () => (
  <div className="flex flex-col gap-[8px]">
    <Checkbox isReadOnly defaultSelected>
      Locked
    </Checkbox>
    <Checkbox isRequired>Agree</Checkbox>
  </div>
);
// #endregion

// #region variant: ASCII glyphs
const ASCIIGlyphs = () => (
  <Checkbox glyphs="ascii" defaultSelected>
    Plain
  </Checkbox>
);
// #endregion

const doc: ComponentDoc = {
  name: "Checkbox",
  slug: "checkbox",
  group: "Selection",
  description:
    "A box that is on, off or mixed, toggled by Space or a click. Inside a CheckboxGroup its value joins the group's.",
  Demo,
  variants: [
    {
      title: "Indeterminate",
      Demo: Indeterminate,
      source: `const Indeterminate = () => <Checkbox isIndeterminate>Select all</Checkbox>;`,
    },
    {
      title: "Disabled and invalid",
      Demo: DisabledAndInvalid,
      source: `const DisabledAndInvalid = () => (
  <div className="flex flex-col gap-[8px]">
    <Checkbox isDisabled>Unavailable</Checkbox>
    <Checkbox isInvalid>Required consent</Checkbox>
  </div>
);`,
    },
    {
      title: "Read only and required",
      Demo: ReadOnlyAndRequired,
      source: `const ReadOnlyAndRequired = () => (
  <div className="flex flex-col gap-[8px]">
    <Checkbox isReadOnly defaultSelected>
      Locked
    </Checkbox>
    <Checkbox isRequired>Agree</Checkbox>
  </div>
);`,
    },
    {
      title: "ASCII glyphs",
      Demo: ASCIIGlyphs,
      source: `const ASCIIGlyphs = () => (
  <Checkbox glyphs="ascii" defaultSelected>
    Plain
  </Checkbox>
);`,
    },
  ],
  props: [
    { name: "id", type: "string", description: "Element id." },
    {
      name: "value",
      type: "string",
      description: "The value this checkbox adds to its CheckboxGroup; required inside one.",
    },
    {
      name: "isSelected",
      type: "boolean",
      description: "The controlled selection; pair it with onChange.",
    },
    {
      name: "defaultSelected",
      type: "boolean",
      default: "false",
      description: "The initial selection of an uncontrolled checkbox.",
    },
    {
      name: "isIndeterminate",
      type: "boolean",
      default: "false",
      description: "Shows the mixed glyph; a press still toggles the selection underneath.",
    },
    {
      name: "isDisabled",
      type: "boolean",
      default: "false",
      description: "Leaves the Tab order and ignores input.",
    },
    {
      name: "isReadOnly",
      type: "boolean",
      default: "false",
      description: "Stays focusable but never changes.",
    },
    {
      name: "isRequired",
      type: "boolean",
      default: "false",
      description: "Marks the checkbox required for styling.",
    },
    {
      name: "isInvalid",
      type: "boolean",
      default: "false",
      description: "Marks the checkbox invalid for styling.",
    },
    {
      name: "glyphs",
      type: '"unicode" | "ascii"',
      default: '"unicode"',
      description: "Which default glyphs draw the box.",
    },
    {
      name: "onChange",
      type: "(isSelected: boolean) => void",
      description: "Called with the new selection.",
    },
    {
      name: "autoFocus",
      type: "boolean",
      description: "Takes focus when it mounts.",
    },
    {
      name: "excludeFromTabOrder",
      type: "boolean",
      description: "Keeps it focusable by ref but off the Tab walk.",
    },
    {
      name: "onPress",
      type: "(event: PressEvent) => void",
      description:
        "Also onPressStart, onPressEnd and onPressChange; onHoverStart, onHoverEnd, onHoverChange; onFocus, onBlur, onFocusChange; onKeyDown, onKeyUp.",
    },
    {
      name: "aria-label",
      type: "string",
      description: "Names the checkbox when its content is not plain text.",
    },
    {
      name: "aria-labelledby",
      type: "string",
      description: "Id of the element naming the checkbox.",
    },
    {
      name: "aria-describedby",
      type: "string",
      description: "Id of the element describing the checkbox.",
    },
    {
      name: "slot",
      type: "string | null",
      description: "Names the slot of CheckboxContext to read.",
    },
    {
      name: "name",
      type: "string",
      description:
        "The key of the value in the data of an enclosing Form, and of its server errors.",
    },
    {
      name: "validationBehavior",
      type: '"native" | "aria"',
      description:
        "native (the default, or the Form's) holds an error back until blur, Enter or submit and blocks the submit; aria shows it live and never blocks.",
    },
    {
      name: "className",
      type: "string | (values) => string",
      default: '"flex flex-row gap-1 ..."',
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
        "The label after the default glyph, or a function that draws the whole content (give it aria-label).",
    },
    { name: "ref", type: "Ref<DirectHandle>", description: "The checkbox's host element." },
  ],
  renderProps: [
    { name: "isSelected", type: "boolean", description: "The box is on." },
    { name: "isIndeterminate", type: "boolean", description: "The box shows the mixed state." },
    { name: "isHovered", type: "boolean", description: "The pointer is over the checkbox." },
    {
      name: "isPressed",
      type: "boolean",
      description: "A mouse button is held on it (data-pressed).",
    },
    { name: "isFocused", type: "boolean", description: "It holds focus." },
    { name: "isFocusVisible", type: "boolean", description: "It holds focus by keyboard." },
    { name: "isDisabled", type: "boolean", description: "It is disabled." },
    { name: "isReadOnly", type: "boolean", description: "It is read only." },
    { name: "isInvalid", type: "boolean", description: "It is invalid." },
    { name: "isRequired", type: "boolean", description: "It is required." },
  ],
  dataAttributes: [
    { name: "data-selected", description: "Present while the box is on." },
    { name: "data-indeterminate", description: "Present while the box is mixed." },
    { name: "data-hovered", description: "Present while the pointer is over it." },
    { name: "data-focused", description: "Present while it holds focus." },
    { name: "data-focus-visible", description: "Present while it holds focus by keyboard." },
    { name: "data-disabled", description: "Present while disabled." },
    { name: "data-readonly", description: "Present while read only." },
    { name: "data-invalid", description: "Present while invalid." },
    { name: "data-required", description: "Present while required." },
  ],
  keys: [
    { key: "Space", action: "Toggles the checkbox." },
    { key: "Tab", action: "Moves to and from the checkbox; each one in a group is a stop." },
  ],
  a11y: {
    role: "checkbox",
    name: "its label text, else aria-label",
    states: ["checked", "disabled"],
    notes: [
      "Enter does not toggle, as in React Aria.",
      "The drawn box is small; its click target is at least 48 by 48 CSS px.",
      "Accessibility has only checked and unchecked, so mixed reads as unchecked (aria-checked stays mixed on the element).",
      "Invalid, read-only and required only affect styling.",
    ],
  },
  source: `const Demo = () => (
  <div className="flex flex-col gap-[8px]">
    <Checkbox defaultSelected>Subscribe to updates</Checkbox>
    <Checkbox>Accept the terms</Checkbox>
  </div>
);`,
};

export default doc;
