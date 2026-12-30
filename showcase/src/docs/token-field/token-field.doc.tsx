import type { ComponentDoc } from "../shared/doc.ts";
import { FieldError, Label, Text, TokenField, TokenInput } from "@synthryn/sytui";

// #region demo
const Demo = () => (
  <TokenField defaultValue={["terminal", "react"]}>
    <Label>Topics</Label>
    <TokenInput placeholder="Add a topic" />
    <Text slot="description">Enter or a comma adds it</Text>
  </TokenField>
);
// #endregion

// #region variant: Read-only, disabled and invalid
const States = () => (
  <div className="flex flex-col gap-1">
    <TokenField aria-label="Owners" isReadOnly defaultValue={["ada"]}>
      <TokenInput />
    </TokenField>
    <TokenField aria-label="Reviewers" isDisabled defaultValue={["grace"]}>
      <TokenInput />
    </TokenField>
    <TokenField isRequired isInvalid>
      <Label>Labels</Label>
      <TokenInput size="large" />
      <FieldError>Add at least one label</FieldError>
    </TokenField>
  </div>
);
// #endregion

const doc: ComponentDoc = {
  name: "TokenField",
  slug: "token-field",
  group: "Text input",
  description:
    "A text field whose committed values show as removable tokens. Enter or a comma adds the text, and Backspace in the empty input removes the last token.",
  Demo,
  stage: "wide",
  variants: [
    {
      title: "Read-only, disabled and invalid",
      Demo: States,
      source: `const States = () => (
  <div className="flex flex-col gap-1">
    <TokenField aria-label="Owners" isReadOnly defaultValue={["ada"]}>
      <TokenInput />
    </TokenField>
    <TokenField aria-label="Reviewers" isDisabled defaultValue={["grace"]}>
      <TokenInput />
    </TokenField>
    <TokenField isRequired isInvalid>
      <Label>Labels</Label>
      <TokenInput size="large" />
      <FieldError>Add at least one label</FieldError>
    </TokenField>
  </div>
);`,
    },
  ],
  props: [
    { name: "id", type: "string", description: "Element id." },
    { name: "value", type: "readonly string[]", description: "The committed tokens, each once." },
    { name: "defaultValue", type: "readonly string[]", description: "The initial tokens." },
    {
      name: "onChange",
      type: "(value: string[]) => void",
      description: "Called with the new tokens.",
    },
    { name: "isDisabled", type: "boolean", default: "false", description: "Takes no input." },
    { name: "isReadOnly", type: "boolean", default: "false", description: "Keeps its tokens." },
    { name: "isRequired", type: "boolean", default: "false", description: "Needs a token." },
    {
      name: "isInvalid",
      type: "boolean",
      default: "false",
      description: "Marks the value invalid.",
    },
    { name: "name", type: "string", description: "The key of the tokens in a Form's data." },
    {
      name: "validationBehavior",
      type: '"native" | "aria"',
      default: '"native"',
      description: "native blocks a submit while invalid.",
    },
    { name: "aria-label", type: "string", description: "Names the field without a Label." },
    { name: "aria-labelledby", type: "string", description: "Id of the element naming the field." },
    { name: "aria-describedby", type: "string", description: "Id of an element describing it." },
    {
      name: "className",
      type: "string | (values) => string",
      description: "A string adds to the default utilities, a function replaces them.",
    },
    {
      name: "style",
      type: "CSSProperties | (values) => CSSProperties",
      description: "Inline declarations.",
    },
    {
      name: "children",
      type: "ReactNode | (values) => ReactNode",
      description: "A Label, the TokenInput, a description Text and a FieldError.",
    },
    { name: "ref", type: "Ref<DirectHandle>", description: "The text input." },
  ],
  renderProps: [
    { name: "isEmpty", type: "boolean", description: "No token is committed." },
    { name: "isDisabled", type: "boolean", description: "The field takes no input." },
    { name: "isInvalid", type: "boolean", description: "The value is invalid." },
    { name: "isReadOnly", type: "boolean", description: "The tokens cannot change." },
    { name: "isRequired", type: "boolean", description: "A token is needed." },
  ],
  dataAttributes: [],
  keys: [
    { key: "Enter", action: "Adds the text as a token; with no text, submits the form." },
    { key: ",", action: "Adds the text before it as a token." },
    { key: "Backspace", action: "In the empty input, removes the last token." },
    { key: "ArrowLeft / ArrowRight", action: "Moves between the tokens." },
    { key: "Delete", action: "Removes the focused token." },
  ],
  a11y: {
    role: "textbox",
    name: "Label, aria-label or aria-labelledby",
    states: ["aria-invalid", "aria-required", "aria-readonly"],
    notes: ["The tokens are a grid named like the field, one Tab stop before or after the input."],
  },
  source: `const Demo = () => (
  <TokenField defaultValue={["terminal", "react"]}>
    <Label>Topics</Label>
    <TokenInput placeholder="Add a topic" />
    <Text slot="description">Enter or a comma adds it</Text>
  </TokenField>
);`,
};

export default doc;
