import type { ComponentDoc } from "../shared/doc.ts";
import { Button } from "@synthryn/sytui";
import { buttonAxes } from "./button.axes.tsx";

// #region demo
const Demo = () => (
  <div className="flex flex-row flex-wrap gap-2">
    <Button onPress={() => undefined}>Save</Button>
    <Button variant="secondary">Cancel</Button>
    <Button variant="destructive">Delete</Button>
    <Button variant="quiet">Skip</Button>
  </div>
);
// #endregion

// #region variant: Disabled and pending
const DisabledAndPending = () => (
  <div className="flex flex-row flex-wrap gap-2">
    <Button isDisabled>Disabled</Button>
    <Button isPending>Saving</Button>
  </div>
);
// #endregion

// #region variant: Small
const Small = () => (
  <div className="flex flex-row flex-wrap gap-2">
    <Button size="small">Save</Button>
    <Button size="small" variant="secondary">
      Cancel
    </Button>
  </div>
);
// #endregion

const doc: ComponentDoc = {
  name: "Button",
  slug: "button",
  group: "Actions",
  description:
    "A pressable control activated by Enter, Space or a click. It reports hover, press, focus, disabled and pending state for styling.",
  Demo,
  axes: buttonAxes,
  variants: [
    {
      title: "Disabled and pending",
      Demo: DisabledAndPending,
      source: `const DisabledAndPending = () => (
  <div className="flex flex-row flex-wrap gap-2">
    <Button isDisabled>Disabled</Button>
    <Button isPending>Saving</Button>
  </div>
);`,
    },
    {
      title: "Small",
      Demo: Small,
      source: `const Small = () => (
  <div className="flex flex-row flex-wrap gap-2">
    <Button size="small">Save</Button>
    <Button size="small" variant="secondary">
      Cancel
    </Button>
  </div>
);`,
    },
  ],
  props: [
    { name: "id", type: "string", description: "Element id." },
    {
      name: "variant",
      type: '"primary" | "secondary" | "destructive" | "quiet"',
      default: '"primary"',
      description: "The default look. A string className replaces it.",
    },
    {
      name: "size",
      type: '"small" | "default" | "large" | "icon"',
      default: '"default"',
      description:
        "Height, the same as fields and selects: small is one row, default two rows as pixels and three as characters, large three. icon is a default-height box for one glyph. Small buttons still get a 48 px click target.",
    },
    {
      name: "isDisabled",
      type: "boolean",
      default: "false",
      description: "Removes the button from the Tab order and ignores every press.",
    },
    {
      name: "isPending",
      type: "boolean",
      default: "false",
      description: "Keeps focus but ignores presses and publishes the disabled state.",
    },
    { name: "autoFocus", type: "boolean", description: "Takes focus when it mounts." },
    {
      name: "type",
      type: '"button" | "submit" | "reset"',
      default: '"button"',
      description: "submit and reset press the enclosing Form's submit or reset after onPress.",
    },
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
      description: "Names the slot of ButtonContext to read.",
    },
    {
      name: "look",
      type: "string | (control) => string",
      description:
        "The classes a control built on Button starts from instead of Button's own; className adds to them.",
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
    { name: "isPending", type: "boolean", description: "The button is pending." },
  ],
  dataAttributes: [
    { name: "data-hovered", description: "Present while the pointer is over the button." },
    { name: "data-pressed", description: "Present while a mouse press is held." },
    { name: "data-focused", description: "Present while the button holds focus." },
    { name: "data-focus-visible", description: "Present while focused after a key press." },
    { name: "data-disabled", description: "Present while disabled." },
    { name: "data-pending", description: "Present while pending." },
  ],
  keys: [
    { key: "Enter", action: "Presses the button." },
    { key: "Space", action: "Presses the button." },
  ],
  a11y: {
    role: "button",
    name: "aria-label, else the text of its children",
    states: ["disabled"],
    notes: [
      "A pending button publishes the disabled state and stays focusable.",
      "data-pressed is present only during a mouse press.",
    ],
  },
  source: `const Demo = () => (
  <div className="flex flex-row flex-wrap gap-2">
    <Button onPress={() => undefined}>Save</Button>
    <Button variant="secondary">Cancel</Button>
    <Button variant="destructive">Delete</Button>
    <Button variant="quiet">Skip</Button>
  </div>
);`,
};

export default doc;
