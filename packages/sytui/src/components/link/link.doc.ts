import { createElement } from "react";
import type { ComponentDoc } from "../shared/doc.ts";
import { Link } from "./link.ts";

// #region demo
const Demo = () =>
  createElement(
    "view",
    { className: "flex flex-col gap-1" },
    createElement(Link, { onPress: () => undefined }, "Documentation"),
    createElement(Link, { "aria-current": "page" }, "Home"),
  );
// #endregion

export default {
  name: "Link",
  slug: "link",
  group: "Actions",
  description:
    "A pressable link activated by Enter or a click, never by Space. It reports hover, press, focus, current and disabled state.",
  Demo,
  variants: [
    {
      title: "Disabled",
      Demo: () => createElement(Link, { isDisabled: true }, "Unavailable"),
    },
  ],
  props: [
    { name: "id", type: "string", description: "Element id." },
    {
      name: "isDisabled",
      type: "boolean",
      default: "false",
      description: "Removes the link from the Tab order and ignores every press.",
    },
    { name: "autoFocus", type: "boolean", description: "Takes focus when it mounts." },
    {
      name: "excludeFromTabOrder",
      type: "boolean",
      description: "Leaves the link reachable by ref.focus() but off the Tab walk.",
    },
    {
      name: "aria-current",
      type: "string",
      description:
        'Marks the link as the current location, for example "page"; "false" unmarks it.',
    },
    {
      name: "aria-label",
      type: "string",
      description: "Names a link whose children have no text.",
    },
    { name: "aria-labelledby", type: "string", description: "Id of the element naming the link." },
    {
      name: "aria-describedby",
      type: "string",
      description: "Id of the element describing the link.",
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
      description: "Called when a press ends, also away from the link.",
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
    { name: "slot", type: "string | null", description: "Names the slot of LinkContext to read." },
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
      type: "ReactNode | (values) => ReactNode",
      description: "The link's content.",
    },
    { name: "ref", type: "Ref<DirectHandle>", description: "The link's host element." },
  ],
  renderProps: [
    { name: "isHovered", type: "boolean", description: "The pointer is over the link." },
    {
      name: "isPressed",
      type: "boolean",
      description: "A mouse press is held (data-pressed); a key press is instant and never held.",
    },
    { name: "isFocused", type: "boolean", description: "The link holds focus." },
    { name: "isFocusVisible", type: "boolean", description: "It holds focus after a key press." },
    { name: "isDisabled", type: "boolean", description: "The link is disabled." },
    { name: "isCurrent", type: "boolean", description: "aria-current marks the link." },
  ],
  dataAttributes: [
    { name: "data-hovered", description: "Present while the pointer is over the link." },
    { name: "data-pressed", description: "Present while a mouse press is held." },
    { name: "data-focused", description: "Present while the link holds focus." },
    { name: "data-focus-visible", description: "Present while focused after a key press." },
    { name: "data-disabled", description: "Present while disabled." },
    { name: "data-current", description: "Present while aria-current marks the link." },
  ],
  keys: [
    { key: "Enter", action: "Presses the link." },
    { key: "Space", action: "Does nothing: a link is not a button." },
  ],
  a11y: {
    role: "link",
    name: "aria-label, else the text of its children",
    states: ["current"],
    notes: [
      "`aria-current` (a token such as `page`, or bare) is published as the link's `current` state; disabled is style only.",
      "The link has no href: a terminal has nowhere to navigate, so onPress does the work.",
      "The host routes Space as text, which no key handler sees: the link drops a keyboard press that no Enter key down preceded.",
    ],
  },
  source: `const Demo = () =>
  createElement(
    "view",
    { className: "flex flex-col gap-1" },
    createElement(Link, { onPress: () => undefined }, "Documentation"),
    createElement(Link, { "aria-current": "page" }, "Home"),
  );`,
} satisfies ComponentDoc;
