import type { ComponentDoc } from "../shared/doc.ts";
import { Checkbox, CheckboxGroup, Label, Text } from "@synthryn/sytui";

// #region demo
const Demo = () => (
  <CheckboxGroup defaultValue={["email"]}>
    <Label>Notify me by</Label>
    <Checkbox value="email">Email</Checkbox>
    <Checkbox value="sms">SMS</Checkbox>
    <Checkbox value="push">Push</Checkbox>
    <Text slot="description">Pick any</Text>
  </CheckboxGroup>
);
// #endregion

// #region variant: Disabled and invalid
const DisabledAndInvalid = () => (
  <CheckboxGroup aria-label="Toppings" isDisabled isInvalid>
    <Checkbox value="cheese">Cheese</Checkbox>
    <Checkbox value="olives">Olives</Checkbox>
  </CheckboxGroup>
);
// #endregion

// #region variant: Read only and required
const ReadOnlyAndRequired = () => (
  <CheckboxGroup aria-label="Terms" isReadOnly isRequired defaultValue={["a"]}>
    <Checkbox value="a">Accept</Checkbox>
    <Checkbox value="b">Subscribe</Checkbox>
  </CheckboxGroup>
);
// #endregion

const doc: ComponentDoc = {
  name: "CheckboxGroup",
  slug: "checkbox-group",
  group: "Selection",
  description:
    "Owns the selection of the checkboxes inside it as a list of values. Its Label names it and its description describes it.",
  Demo,
  variants: [
    {
      title: "Disabled and invalid",
      Demo: DisabledAndInvalid,
      source: `const DisabledAndInvalid = () => (
  <CheckboxGroup aria-label="Toppings" isDisabled isInvalid>
    <Checkbox value="cheese">Cheese</Checkbox>
    <Checkbox value="olives">Olives</Checkbox>
  </CheckboxGroup>
);`,
    },
    {
      title: "Read only and required",
      Demo: ReadOnlyAndRequired,
      source: `const ReadOnlyAndRequired = () => (
  <CheckboxGroup aria-label="Terms" isReadOnly isRequired defaultValue={["a"]}>
    <Checkbox value="a">Accept</Checkbox>
    <Checkbox value="b">Subscribe</Checkbox>
  </CheckboxGroup>
);`,
    },
  ],
  props: [
    { name: "id", type: "string", description: "Element id." },
    {
      name: "value",
      type: "readonly string[]",
      description: "The controlled selected values; pair it with onChange.",
    },
    {
      name: "defaultValue",
      type: "readonly string[]",
      default: "[]",
      description: "The initially selected values of an uncontrolled group.",
    },
    {
      name: "onChange",
      type: "(value: string[]) => void",
      description: "Called with the selected values after a checkbox toggles.",
    },
    {
      name: "isDisabled",
      type: "boolean",
      default: "false",
      description: "Disables every checkbox inside.",
    },
    {
      name: "isReadOnly",
      type: "boolean",
      default: "false",
      description: "Keeps the checkboxes focusable but unchangeable.",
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
      description: "Names the slot of CheckboxGroupContext to read.",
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
      description: "The Label, the Checkboxes, a description and a FieldError.",
    },
    { name: "ref", type: "Ref<DirectHandle>", description: "The group's host element." },
  ],
  renderProps: [
    { name: "isDisabled", type: "boolean", description: "The group is disabled." },
    { name: "isReadOnly", type: "boolean", description: "The group is read only." },
    { name: "isRequired", type: "boolean", description: "The group is required." },
    { name: "isInvalid", type: "boolean", description: "The group is invalid." },
    { name: "isFocusWithin", type: "boolean", description: "A checkbox inside holds focus." },
  ],
  dataAttributes: [
    { name: "data-disabled", description: "Present while disabled." },
    { name: "data-readonly", description: "Present while read only." },
    { name: "data-required", description: "Present while required." },
    { name: "data-invalid", description: "Present while invalid." },
    { name: "data-focus-within", description: "Present while a checkbox inside holds focus." },
  ],
  keys: [
    { key: "Tab", action: "Visits each checkbox in turn." },
    { key: "Space", action: "Toggles the focused checkbox." },
  ],
  a11y: {
    role: "group",
    name: "its Label, else aria-label",
    states: ["disabled"],
    notes: [
      "A group with neither a Label nor aria-label is not published.",
      'A Text inside the group needs slot="description" or slot="errorMessage".',
    ],
  },
  source: `const Demo = () => (
  <CheckboxGroup defaultValue={["email"]}>
    <Label>Notify me by</Label>
    <Checkbox value="email">Email</Checkbox>
    <Checkbox value="sms">SMS</Checkbox>
    <Checkbox value="push">Push</Checkbox>
    <Text slot="description">Pick any</Text>
  </CheckboxGroup>
);`,
};

export default doc;
