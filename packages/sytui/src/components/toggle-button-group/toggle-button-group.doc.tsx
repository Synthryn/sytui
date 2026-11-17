import type { ComponentDoc } from "../shared/doc.ts";
import { ToggleButton } from "../toggle-button/toggle-button.ts";
import { ToggleButtonGroup } from "./toggle-button-group.ts";
import { useState } from "react";

// #region demo
const TextStyles = () => {
  const [styles, setStyles] = useState(new Set(["bold"]));
  return (
    <div className="flex flex-col gap-1">
      <ToggleButtonGroup
        aria-label="Text style"
        selectionMode="multiple"
        selectedKeys={styles}
        onSelectionChange={setStyles}
      >
        <ToggleButton id="bold" aria-label="Bold">
          <span className="font-bold">B</span>
        </ToggleButton>
        <ToggleButton id="italic" aria-label="Italic">
          <span className="italic">I</span>
        </ToggleButton>
        <ToggleButton id="underline" aria-label="Underline">
          <span className="underline">U</span>
        </ToggleButton>
      </ToggleButtonGroup>
      <span
        className={[
          styles.has("bold") ? "font-bold" : "",
          styles.has("italic") ? "italic" : "",
          styles.has("underline") ? "underline" : "",
        ].join(" ")}
      >
        Sample text
      </span>
    </div>
  );
};

const Demo = () => <TextStyles />;
// #endregion

// #region variant: Single selection, vertical and disabled
const SingleSelectionVerticalAndDisabled = () => (
  <ToggleButtonGroup
    aria-label="Align"
    orientation="vertical"
    isDisabled
    defaultSelectedKeys={["left"]}
  >
    <ToggleButton id="left">Left</ToggleButton>
    <ToggleButton id="right">Right</ToggleButton>
  </ToggleButtonGroup>
);
// #endregion

export default {
  name: "ToggleButtonGroup",
  slug: "toggle-button-group",
  group: "Actions",
  description:
    "Groups ToggleButtons and keeps their selection, one at a time or many. Tab visits each button.",
  Demo,
  variants: [
    {
      title: "Single selection, vertical and disabled",
      Demo: SingleSelectionVerticalAndDisabled,
      source: `const SingleSelectionVerticalAndDisabled = () => (
  <ToggleButtonGroup
    aria-label="Align"
    orientation="vertical"
    isDisabled
    defaultSelectedKeys={["left"]}
  >
    <ToggleButton id="left">Left</ToggleButton>
    <ToggleButton id="right">Right</ToggleButton>
  </ToggleButtonGroup>
);`,
    },
  ],
  props: [
    { name: "id", type: "string", description: "Element id." },
    {
      name: "selectionMode",
      type: '"single" | "multiple"',
      default: '"single"',
      description: "Whether one button or any number can be selected.",
    },
    {
      name: "selectedKeys",
      type: "Iterable<string>",
      description: "The ids of the selected buttons (controlled).",
    },
    {
      name: "defaultSelectedKeys",
      type: "Iterable<string>",
      description: "The ids of the initially selected buttons (uncontrolled).",
    },
    {
      name: "onSelectionChange",
      type: "(keys: Set<string>) => void",
      description: "Called with the new set of selected ids.",
    },
    {
      name: "disallowEmptySelection",
      type: "boolean",
      default: "false",
      description: "Keeps the last selected button on.",
    },
    {
      name: "isDisabled",
      type: "boolean",
      default: "false",
      description: "Disables every button of the group.",
    },
    {
      name: "orientation",
      type: '"horizontal" | "vertical"',
      default: '"horizontal"',
      description: "Lays the buttons in a row or a column.",
    },
    {
      name: "aria-label",
      type: "string",
      description: "Names the group; without it the text of its buttons names it.",
    },
    { name: "aria-labelledby", type: "string", description: "Id of the element naming the group." },
    {
      name: "slot",
      type: "string | null",
      description: "Names the slot of ToggleButtonGroupContext to read.",
    },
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
      description: "The ToggleButtons.",
    },
    { name: "ref", type: "Ref<DirectHandle>", description: "The group's host element." },
  ],
  renderProps: [
    { name: "isDisabled", type: "boolean", description: "The group is disabled." },
    { name: "orientation", type: '"horizontal" | "vertical"', description: "The layout axis." },
  ],
  dataAttributes: [
    { name: "data-disabled", description: "Present while disabled." },
    { name: "data-orientation", description: "The layout axis, horizontal or vertical." },
  ],
  keys: [
    { key: "Tab", action: "Moves to the next button; each button is a tab stop." },
    { key: "Enter / Space", action: "Toggles the focused button." },
  ],
  a11y: {
    role: "group",
    name: "aria-label",
    states: ["disabled"],
    notes: [
      "Published as a group in both modes; a single-selection group is not a radiogroup.",
      "A group with neither aria-label nor text is not published.",
    ],
  },
  source: `const TextStyles = () => {
  const [styles, setStyles] = useState(new Set(["bold"]));
  return (
    <div className="flex flex-col gap-1">
      <ToggleButtonGroup
        aria-label="Text style"
        selectionMode="multiple"
        selectedKeys={styles}
        onSelectionChange={setStyles}
      >
        <ToggleButton id="bold" aria-label="Bold">
          <span className="font-bold">B</span>
        </ToggleButton>
        <ToggleButton id="italic" aria-label="Italic">
          <span className="italic">I</span>
        </ToggleButton>
        <ToggleButton id="underline" aria-label="Underline">
          <span className="underline">U</span>
        </ToggleButton>
      </ToggleButtonGroup>
      <span
        className={[
          styles.has("bold") ? "font-bold" : "",
          styles.has("italic") ? "italic" : "",
          styles.has("underline") ? "underline" : "",
        ].join(" ")}
      >
        Sample text
      </span>
    </div>
  );
};

const Demo = () => <TextStyles />;`,
} satisfies ComponentDoc;
