import type { ComponentDoc } from "../shared/doc.ts";
import { Switch } from "@synthryn/sytui";

// #region demo
const Demo = () => (
  <div className="flex flex-col gap-[8px]">
    <Switch defaultSelected>Notifications</Switch>
    <Switch>Airplane mode</Switch>
  </div>
);
// #endregion

// #region variant: Disabled
const Disabled = () => (
  <div className="flex flex-col gap-[8px]">
    <Switch isDisabled>Locked off</Switch>
    <Switch isDisabled defaultSelected>
      Locked on
    </Switch>
  </div>
);
// #endregion

// #region variant: Read only
const ReadOnly = () => <Switch isReadOnly>Managed by policy</Switch>;
// #endregion

// #region variant: Invalid
const Invalid = () => <Switch isInvalid>Accept the terms</Switch>;
// #endregion

// #region variant: ASCII glyphs
const ASCIIGlyphs = () => (
  <Switch glyphs="ascii" defaultSelected>
    Plain
  </Switch>
);
// #endregion

const doc: ComponentDoc = {
  name: "Switch",
  slug: "switch",
  group: "Selection",
  description: "A setting that is on or off and takes effect at once, flipped by Space or a click.",
  Demo,
  variants: [
    {
      title: "Disabled",
      Demo: Disabled,
      source: `const Disabled = () => (
  <div className="flex flex-col gap-[8px]">
    <Switch isDisabled>Locked off</Switch>
    <Switch isDisabled defaultSelected>
      Locked on
    </Switch>
  </div>
);`,
    },
    {
      title: "Read only",
      Demo: ReadOnly,
      source: `const ReadOnly = () => <Switch isReadOnly>Managed by policy</Switch>;`,
    },
    {
      title: "Invalid",
      Demo: Invalid,
      source: `const Invalid = () => <Switch isInvalid>Accept the terms</Switch>;`,
    },
    {
      title: "ASCII glyphs",
      Demo: ASCIIGlyphs,
      source: `const ASCIIGlyphs = () => (
  <Switch glyphs="ascii" defaultSelected>
    Plain
  </Switch>
);`,
    },
  ],
  props: [
    { name: "id", type: "string", description: "Element id." },
    {
      name: "isSelected",
      type: "boolean",
      description: "The controlled state; pair it with onChange.",
    },
    {
      name: "defaultSelected",
      type: "boolean",
      default: "false",
      description: "The initial state of an uncontrolled switch.",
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
      name: "isInvalid",
      type: "boolean",
      default: "false",
      description: "Shows it in the error colour; a Form does not submit while it is set.",
    },
    {
      name: "glyphs",
      type: '"unicode" | "ascii"',
      default: '"unicode"',
      description: "Which default glyphs draw the track.",
    },
    {
      name: "onChange",
      type: "(isSelected: boolean) => void",
      description: "Called with the new state.",
    },
    { name: "autoFocus", type: "boolean", description: "Takes focus when it mounts." },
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
      description: "Names the switch when its content is not plain text.",
    },
    {
      name: "aria-labelledby",
      type: "string",
      description: "Id of the element naming the switch.",
    },
    {
      name: "aria-describedby",
      type: "string",
      description: "Id of the element describing the switch.",
    },
    {
      name: "slot",
      type: "string | null",
      description: "Names the slot of SwitchContext to read.",
    },
    {
      name: "name",
      type: "string",
      description:
        "The key of the value in the data of an enclosing Form, and of its server errors.",
    },
    {
      name: "value",
      type: "string",
      description: 'What a Form submits while the switch is on. Default "on".',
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
        "The label after the default track, or a function that draws the whole content (give it aria-label).",
    },
    { name: "ref", type: "Ref<DirectHandle>", description: "The switch's host element." },
  ],
  renderProps: [
    { name: "isSelected", type: "boolean", description: "The switch is on." },
    { name: "isHovered", type: "boolean", description: "The pointer is over the switch." },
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
  ],
  dataAttributes: [
    { name: "data-selected", description: "Present while the switch is on." },
    { name: "data-hovered", description: "Present while the pointer is over it." },
    { name: "data-focused", description: "Present while it holds focus." },
    { name: "data-focus-visible", description: "Present while it holds focus by keyboard." },
    { name: "data-disabled", description: "Present while disabled." },
    { name: "data-readonly", description: "Present while read only." },
    { name: "data-invalid", description: "Present while invalid." },
  ],
  keys: [
    { key: "Space", action: "Flips the switch." },
    { key: "Tab", action: "Moves to and from the switch." },
  ],
  a11y: {
    role: "switch",
    name: "its label text, else aria-label",
    states: ["checked", "disabled"],
    notes: [
      "Enter does not flip it, as in React Aria.",
      "The drawn control is small; its pointer target is at least 48 by 48 CSS px (whole cells on the cell route), so a click in the rows or columns around it still counts.",
      "Read-only is a styling state; the accessibility contract does not carry it.",
    ],
  },
  source: `const Demo = () => (
  <div className="flex flex-col gap-[8px]">
    <Switch defaultSelected>Notifications</Switch>
    <Switch>Airplane mode</Switch>
  </div>
);`,
};

export default doc;
