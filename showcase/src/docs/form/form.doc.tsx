import type { ComponentDoc } from "../shared/doc.ts";
import { Button, FieldError, Form, Input, Label, TextField } from "@synthryn/sytui";

// #region demo
const Demo = () => (
  <Form aria-label="Sign in" onSubmit={() => undefined}>
    <TextField name="user" isRequired>
      <Label>User</Label>
      <Input />
      <FieldError />
    </TextField>
    <Button type="submit">Sign in</Button>
  </Form>
);
// #endregion

// #region variant: Server errors
const ServerErrors = () => (
  <Form aria-label="Register" validationErrors={{ user: "Name taken" }}>
    <TextField name="user" defaultValue="kitty">
      <Label>User</Label>
      <Input />
      <FieldError />
    </TextField>
  </Form>
);
// #endregion

const doc: ComponentDoc = {
  name: "Form",
  slug: "form",
  group: "Forms",
  description:
    "Groups fields: Enter in a text field submits it, native validation blocks an invalid submit, and server errors reach the fields by name.",
  Demo,
  variants: [
    {
      title: "Server errors",
      Demo: ServerErrors,
      source: `const ServerErrors = () => (
  <Form aria-label="Register" validationErrors={{ user: "Name taken" }}>
    <TextField name="user" defaultValue="kitty">
      <Label>User</Label>
      <Input />
      <FieldError />
    </TextField>
  </Form>
);`,
    },
  ],
  props: [
    {
      name: "validationBehavior",
      type: '"native" | "aria"',
      default: '"native"',
      description:
        "The default of the fields inside; native blocks a submit while a field is invalid, aria never does.",
    },
    {
      name: "validationErrors",
      type: "Record<string, string | string[]>",
      description:
        "Server-side errors by field name; a field shows its own until its value changes.",
    },
    {
      name: "onSubmit",
      type: "(event: { type: 'submit', data: Record<string, string> }) => void",
      description:
        "Called with the value of every named TextField, TextArea, SearchField, ComboBox, Select, date or time field and picker. NumberField, Checkbox, RadioGroup and Switch are not submitted and do not block a submit.",
    },
    {
      name: "onReset",
      type: "(event: { type: 'reset' }) => void",
      description: "Called after every field was reset.",
    },
    {
      name: "onInvalid",
      type: "(event: { type: 'invalid', fields }) => void",
      description: "Called when native validation blocked a submit, with the invalid fields.",
    },
    {
      name: "aria-label",
      type: "string",
      description: "Names the form; a form publishes to accessibility only with a name.",
    },
    { name: "aria-labelledby", type: "string", description: "Id of an element naming the form." },
    { name: "slot", type: "string | null", description: "Names the slot of FormContext to read." },
    { name: "id", type: "string", description: "Element id." },
    {
      name: "className",
      type: "string | (values) => string",
      default: '"flex-col"',
      description: "A string adds to the default utilities; a function replaces them.",
    },
    {
      name: "style",
      type: "CSSProperties | (values) => CSSProperties",
      description: "Inline declarations.",
    },
    { name: "children", type: "ReactNode | (values) => ReactNode", description: "The fields." },
    { name: "ref", type: "Ref<DirectHandle>", description: "The form's host element." },
  ],
  renderProps: [],
  dataAttributes: [],
  keys: [
    {
      key: "Enter (in a TextField or SearchField)",
      action: "Submits the form; a TextArea inserts a newline instead.",
    },
  ],
  a11y: {
    role: "form",
    name: "aria-label",
    states: [],
    notes: [
      "A submit that native validation blocked moves focus to the first invalid field, whose FieldError is announced.",
      "Controls outside a field submit or reset the form through FormStateContext: submit() and reset().",
    ],
  },
  source: `const Demo = () => (
  <Form aria-label="Sign in" onSubmit={() => undefined}>
    <TextField name="user" isRequired>
      <Label>User</Label>
      <Input />
      <FieldError />
    </TextField>
    <Button type="submit">Sign in</Button>
  </Form>
);`,
};

export default doc;
