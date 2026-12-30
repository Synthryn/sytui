import type { ComponentDoc } from "../shared/doc.ts";
import { ToggleButton } from "@synthryn/sytui";

// #region demo
const Demo = () => (
  <div className="flex flex-row gap-1">
    <ToggleButton defaultSelected>Bold</ToggleButton>
    <ToggleButton>Italic</ToggleButton>
  </div>
);
// #endregion

// #region variant: Disabled
const Disabled = () => (
  <ToggleButton isDisabled isSelected>
    Locked
  </ToggleButton>
);
// #endregion

const doc: ComponentDoc = {
  name: "ToggleButton",
  slug: "toggle-button",
  group: "Actions",
  description:
    "A button that switches between selected and not selected on press, alone or inside a ToggleButtonGroup. It publishes the selected state.",
  Demo,
  variants: [
    {
      title: "Disabled",
      Demo: Disabled,
      source: `const Disabled = () => (
  <ToggleButton isDisabled isSelected>
    Locked
  </ToggleButton>
);`,
    },
  ],
  props: [
    {
      name: "size",
      type: '"small" | "default" | "large" | "icon"',
      default: '"default"',
      description: "The height of its controls.",
    },
    {
      name: "id",
      type: "string",
      description: "Element id; inside a ToggleButtonGroup it is the button's key and is required.",
    },
    { name: "isSelected", type: "boolean", description: "The selected state (controlled)." },
    {
      name: "defaultSelected",
      type: "boolean",
      default: "false",
      description: "The initial selected state (uncontrolled).",
    },
    {
      name: "onChange",
      type: "(isSelected: boolean) => void",
      description:
        "Called when the selected state changes; a group reports through onSelectionChange.",
    },
    {
      name: "isDisabled",
      type: "boolean",
      default: "false",
      description: "Removes the button from the Tab order and ignores every press.",
    },
    { name: "autoFocus", type: "boolean", description: "Takes focus when it mounts." },
    {
      name: "excludeFromTabOrder",
      type: "boolean",
      description: "Leaves the button reachable by ref.focus() but off the Tab walk.",
    },
    {
      name: "aria-label",
      type: "string",
      description: "Names a button whose children have no text.",
    },
    {
      name: "aria-labelledby",
      type: "string",
      description: "Id of the element naming the button.",
    },
    {
      name: "aria-describedby",
      type: "string",
      description: "Id of the element describing the button.",
    },
    { name: "onPress", type: "(event: PressEvent) => void", description: "Called on a press." },
    {
      name: "onPressStart",
      type: "(event: PressEvent) => void",
      description: "Called when a press begins.",
    },
    {
      name: "onPressEnd",
      type: "(event: PressEvent) => void",
      description: "Called when a press ends, also away from the button.",
    },
    {
      name: "onPressChange",
      type: "(isPressed: boolean) => void",
      description: "Called with true on press start and false on press end.",
    },
    {
      name: "onHoverStart",
      type: "(event: StateEvent) => void",
      description: "Called when the pointer enters.",
    },
    {
      name: "onHoverEnd",
      type: "(event: StateEvent) => void",
      description: "Called when the pointer leaves.",
    },
    {
      name: "onHoverChange",
      type: "(isHovering: boolean) => void",
      description: "Called when hover starts or ends.",
    },
    { name: "onFocus", type: "(event: StateEvent) => void", description: "Called on focus." },
    { name: "onBlur", type: "(event: StateEvent) => void", description: "Called on blur." },
    {
      name: "onFocusChange",
      type: "(isFocused: boolean) => void",
      description: "Called when focus is gained or lost.",
    },
    {
      name: "onKeyDown",
      type: "(event: KeyboardEvent) => void",
      description: "Called on key down.",
    },
    { name: "onKeyUp", type: "(event: KeyboardEvent) => void", description: "Called on key up." },
    {
      name: "slot",
      type: "string | null",
      description: "Names the slot of ToggleButtonContext to read.",
    },
    {
      name: "className",
      type: "string | (values) => string",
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
      description: "The button's content.",
    },
    { name: "ref", type: "Ref<DirectHandle>", description: "The button's host element." },
  ],
  renderProps: [
    { name: "isHovered", type: "boolean", description: "The pointer is over the button." },
    {
      name: "isPressed",
      type: "boolean",
      description: "A mouse press is held (data-pressed); a key press is instant and never held.",
    },
    { name: "isFocused", type: "boolean", description: "The button holds focus." },
    { name: "isFocusVisible", type: "boolean", description: "It holds focus after a key press." },
    { name: "isDisabled", type: "boolean", description: "The button is disabled." },
    { name: "isSelected", type: "boolean", description: "The button is on." },
  ],
  dataAttributes: [
    { name: "data-hovered", description: "Present while the pointer is over the button." },
    { name: "data-pressed", description: "Present while a mouse press is held." },
    { name: "data-focused", description: "Present while the button holds focus." },
    { name: "data-focus-visible", description: "Present while focused after a key press." },
    { name: "data-disabled", description: "Present while disabled." },
    { name: "data-selected", description: "Present while selected." },
  ],
  keys: [
    { key: "Enter", action: "Toggles the button." },
    { key: "Space", action: "Toggles the button." },
  ],
  a11y: {
    role: "button",
    name: "aria-label, else the text of its children",
    states: ["selected", "disabled"],
    notes: [
      "The on state is published as selected: the accessibility contract has no pressed state.",
      "data-pressed is present only during a mouse press.",
    ],
  },
  source: `const Demo = () => (
  <div className="flex flex-row gap-1">
    <ToggleButton defaultSelected>Bold</ToggleButton>
    <ToggleButton>Italic</ToggleButton>
  </div>
);`,
};

export default doc;
