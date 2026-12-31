import type { ComponentDoc } from "../shared/doc.ts";
import { Label, Radio, RadioGroup } from "@synthryn/sytui";

// #region demo
const Demo = () => (
  <RadioGroup defaultValue="dark">
    <Label>Theme</Label>
    <Radio value="light">Light</Radio>
    <Radio value="dark">Dark</Radio>
    <Radio value="system">System</Radio>
  </RadioGroup>
);
// #endregion

// #region variant: Horizontal
const Horizontal = () => (
  <RadioGroup aria-label="Size" orientation="horizontal" defaultValue="m">
    <Radio value="s">S</Radio>
    <Radio value="m">M</Radio>
    <Radio value="l">L</Radio>
  </RadioGroup>
);
// #endregion

// #region variant: Disabled and invalid
const DisabledAndInvalid = () => (
  <RadioGroup aria-label="Plan" isDisabled isInvalid>
    <Radio value="free">Free</Radio>
    <Radio value="pro">Pro</Radio>
  </RadioGroup>
);
// #endregion

// #region variant: Read only and required
const ReadOnlyAndRequired = () => (
  <RadioGroup aria-label="Tier" isReadOnly isRequired defaultValue="a">
    <Radio value="a">Alpha</Radio>
    <Radio value="b">Beta</Radio>
  </RadioGroup>
);
// #endregion

const doc: ComponentDoc = {
  name: "RadioGroup",
  slug: "radio-group",
  group: "Selection",
  description:
    "Owns which of its radios is selected and is one Tab stop. The arrow keys move focus and selection between the radios and wrap.",
  Demo,
  variants: [
    {
      title: "Horizontal",
      Demo: Horizontal,
      source: `const Horizontal = () => (
  <RadioGroup aria-label="Size" orientation="horizontal" defaultValue="m">
    <Radio value="s">S</Radio>
    <Radio value="m">M</Radio>
    <Radio value="l">L</Radio>
  </RadioGroup>
);`,
    },
    {
      title: "Disabled and invalid",
      Demo: DisabledAndInvalid,
      source: `const DisabledAndInvalid = () => (
  <RadioGroup aria-label="Plan" isDisabled isInvalid>
    <Radio value="free">Free</Radio>
    <Radio value="pro">Pro</Radio>
  </RadioGroup>
);`,
    },
    {
      title: "Read only and required",
      Demo: ReadOnlyAndRequired,
      source: `const ReadOnlyAndRequired = () => (
  <RadioGroup aria-label="Tier" isReadOnly isRequired defaultValue="a">
    <Radio value="a">Alpha</Radio>
    <Radio value="b">Beta</Radio>
  </RadioGroup>
);`,
    },
  ],
  props: [
    { name: "id", type: "string", description: "Element id." },
    {
      name: "value",
      type: "string | null",
      description: "The controlled selected value; pair it with onChange.",
    },
    {
      name: "defaultValue",
      type: "string | null",
      default: "null",
      description: "The initially selected value of an uncontrolled group.",
    },
    {
      name: "onChange",
      type: "(value: string) => void",
      description: "Called with the value of the radio that became selected.",
    },
    {
      name: "orientation",
      type: '"horizontal" | "vertical"',
      default: '"vertical"',
      description: "Lays the radios out in a row or a column; every arrow key moves either way.",
    },
    {
      name: "isDisabled",
      type: "boolean",
      default: "false",
      description: "Disables every radio inside.",
    },
    {
      name: "isReadOnly",
      type: "boolean",
      default: "false",
      description: "Keeps the radios focusable but unchangeable.",
    },
    {
      name: "isRequired",
      type: "boolean",
      default: "false",
      description: "Marks the group required for styling.",
    },
    {
      name: "isInvalid",
      type: "boolean",
      default: "false",
      description: "Marks the group invalid; a FieldError inside renders.",
    },
    { name: "aria-label", type: "string", description: "Names the group without a Label." },
    { name: "aria-labelledby", type: "string", description: "Id of the element naming the group." },
    {
      name: "aria-describedby",
      type: "string",
      description: "Id of the element describing the group.",
    },
    {
      name: "slot",
      type: "string | null",
      description: "Names the slot of RadioGroupContext to read.",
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
      default: '"flex flex-col w-fit"',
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
      description: "The Label, the Radios, a description and a FieldError.",
    },
    { name: "ref", type: "Ref<DirectHandle>", description: "The group's host element." },
  ],
  renderProps: [
    { name: "orientation", type: '"horizontal" | "vertical"', description: "The layout." },
    { name: "isDisabled", type: "boolean", description: "The group is disabled." },
    { name: "isReadOnly", type: "boolean", description: "The group is read only." },
    { name: "isRequired", type: "boolean", description: "The group is required." },
    { name: "isInvalid", type: "boolean", description: "The group is invalid." },
    { name: "isFocusWithin", type: "boolean", description: "A radio inside holds focus." },
  ],
  dataAttributes: [
    { name: "data-orientation", description: "horizontal or vertical." },
    { name: "data-disabled", description: "Present while disabled." },
    { name: "data-readonly", description: "Present while read only." },
    { name: "data-required", description: "Present while required." },
    { name: "data-invalid", description: "Present while invalid." },
    { name: "data-focus-within", description: "Present while a radio inside holds focus." },
  ],
  keys: [
    {
      key: "Tab",
      action: "Enters the group at the selected radio, or the first when none is selected.",
    },
    { key: "ArrowDown / ArrowRight", action: "Selects the next radio, wrapping." },
    { key: "ArrowUp / ArrowLeft", action: "Selects the previous radio, wrapping." },
    { key: "Space", action: "Selects the focused radio." },
  ],
  a11y: {
    role: "radiogroup",
    name: "its Label, else aria-label",
    states: ["disabled", "orientation"],
    notes: [
      "A group with neither a Label nor aria-label is not published.",
      "The group publishes its `orientation` (vertical by default).",
      "Disabled radios are skipped by Tab and the arrow keys.",
      "The drawn control is small; its pointer target is at least 48 by 48 CSS px (whole cells on the cell route), so a click in the rows or columns around it still counts.",
    ],
  },
  source: `const Demo = () => (
  <RadioGroup defaultValue="dark">
    <Label>Theme</Label>
    <Radio value="light">Light</Radio>
    <Radio value="dark">Dark</Radio>
    <Radio value="system">System</Radio>
  </RadioGroup>
);`,
};

export default doc;
