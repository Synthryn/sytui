import type { ComponentDoc } from "../shared/doc.ts";
import { Button, FieldError, Group, Icon, Input, Label, NumberField, Text } from "@synthryn/sytui";

// #region demo
const Demo = () => (
  <NumberField defaultValue={3} minValue={0} maxValue={10}>
    <Label>Quantity</Label>
    <Group>
      <Input />
      <Button slot="decrement">
        <Icon name="minus" />
      </Button>
      <Button slot="increment">
        <Icon name="plus" />
      </Button>
    </Group>
    <Text slot="description">Between 0 and 10</Text>
    <FieldError />
  </NumberField>
);
// #endregion

// #region variant: Disabled and invalid
const DisabledAndInvalid = () => (
  <NumberField defaultValue={1} aria-label="Count" isDisabled isInvalid>
    <Group>
      <Input />
      <Button slot="decrement">
        <Icon name="minus" />
      </Button>
      <Button slot="increment">
        <Icon name="plus" />
      </Button>
    </Group>
  </NumberField>
);
// #endregion

// #region variant: Read only and required
const ReadOnlyAndRequired = () => (
  <NumberField defaultValue={1} aria-label="Count" isReadOnly isRequired>
    <Group>
      <Input />
      <Button slot="decrement">
        <Icon name="minus" />
      </Button>
      <Button slot="increment">
        <Icon name="plus" />
      </Button>
    </Group>
  </NumberField>
);
// #endregion

// #region variant: Small
const SmallExample = () => (
  <NumberField defaultValue={1} aria-label="Count">
    <Group size="small">
      <Input />
      <Button slot="decrement">
        <Icon name="minus" />
      </Button>
      <Button slot="increment">
        <Icon name="plus" />
      </Button>
    </Group>
  </NumberField>
);
// #endregion

// #region variant: States
const StatesExample = () => (
  <div className="flex flex-col gap-4">
    <NumberField defaultValue={3}>
      <Label>Default</Label>
      <Group>
        <Input />
        <Button slot="decrement">
          <Icon name="minus" />
        </Button>
        <Button slot="increment">
          <Icon name="plus" />
        </Button>
      </Group>
    </NumberField>
    <NumberField defaultValue={3} isReadOnly>
      <Label>Read-only</Label>
      <Group>
        <Input />
        <Button slot="decrement">
          <Icon name="minus" />
        </Button>
        <Button slot="increment">
          <Icon name="plus" />
        </Button>
      </Group>
    </NumberField>
    <NumberField defaultValue={3} isDisabled>
      <Label>Disabled</Label>
      <Group>
        <Input />
        <Button slot="decrement">
          <Icon name="minus" />
        </Button>
        <Button slot="increment">
          <Icon name="plus" />
        </Button>
      </Group>
    </NumberField>
    <NumberField defaultValue={3} isRequired>
      <Label>Required</Label>
      <Group>
        <Input />
        <Button slot="decrement">
          <Icon name="minus" />
        </Button>
        <Button slot="increment">
          <Icon name="plus" />
        </Button>
      </Group>
    </NumberField>
    <NumberField defaultValue={3} isInvalid>
      <Label>Invalid</Label>
      <Group>
        <Input />
        <Button slot="decrement">
          <Icon name="minus" />
        </Button>
        <Button slot="increment">
          <Icon name="plus" />
        </Button>
      </Group>
    </NumberField>
  </div>
);
// #endregion

const doc: ComponentDoc = {
  name: "NumberField",
  slug: "number-field",
  group: "Number",
  description:
    "A text field for a number, parsed and formatted by locale, with step buttons and arrow-key stepping. The text commits on blur or Enter.",
  Demo,
  variants: [
    {
      title: "States",
      Demo: StatesExample,
      source: `const StatesExample = () => (
  <div className="flex flex-col gap-4">
    <NumberField defaultValue={3}>
      <Label>Default</Label>
      <Group>
        <Input />
        <Button slot="decrement">
          <Icon name="minus" />
        </Button>
        <Button slot="increment">
          <Icon name="plus" />
        </Button>
      </Group>
    </NumberField>
    <NumberField defaultValue={3} isReadOnly>
      <Label>Read-only</Label>
      <Group>
        <Input />
        <Button slot="decrement">
          <Icon name="minus" />
        </Button>
        <Button slot="increment">
          <Icon name="plus" />
        </Button>
      </Group>
    </NumberField>
    <NumberField defaultValue={3} isDisabled>
      <Label>Disabled</Label>
      <Group>
        <Input />
        <Button slot="decrement">
          <Icon name="minus" />
        </Button>
        <Button slot="increment">
          <Icon name="plus" />
        </Button>
      </Group>
    </NumberField>
    <NumberField defaultValue={3} isRequired>
      <Label>Required</Label>
      <Group>
        <Input />
        <Button slot="decrement">
          <Icon name="minus" />
        </Button>
        <Button slot="increment">
          <Icon name="plus" />
        </Button>
      </Group>
    </NumberField>
    <NumberField defaultValue={3} isInvalid>
      <Label>Invalid</Label>
      <Group>
        <Input />
        <Button slot="decrement">
          <Icon name="minus" />
        </Button>
        <Button slot="increment">
          <Icon name="plus" />
        </Button>
      </Group>
    </NumberField>
  </div>
);`,
    },
    {
      title: "Disabled and invalid",
      Demo: DisabledAndInvalid,
      source: `const DisabledAndInvalid = () => (
  <NumberField defaultValue={1} aria-label="Count" isDisabled isInvalid>
    <Group>
      <Input />
      <Button slot="decrement">
        <Icon name="minus" />
      </Button>
      <Button slot="increment">
        <Icon name="plus" />
      </Button>
    </Group>
  </NumberField>
);`,
    },
    {
      title: "Read only and required",
      Demo: ReadOnlyAndRequired,
      source: `const ReadOnlyAndRequired = () => (
  <NumberField defaultValue={1} aria-label="Count" isReadOnly isRequired>
    <Group>
      <Input />
      <Button slot="decrement">
        <Icon name="minus" />
      </Button>
      <Button slot="increment">
        <Icon name="plus" />
      </Button>
    </Group>
  </NumberField>
);`,
    },
    {
      title: "Small",
      Demo: SmallExample,
      source: `const SmallExample = () => (
  <NumberField defaultValue={1} aria-label="Count">
    <Group size="small">
      <Input />
      <Button slot="decrement">
        <Icon name="minus" />
      </Button>
      <Button slot="increment">
        <Icon name="plus" />
      </Button>
    </Group>
  </NumberField>
);`,
    },
  ],
  props: [
    { name: "value", type: "number", description: "The controlled number." },
    { name: "defaultValue", type: "number", description: "The initial number when uncontrolled." },
    {
      name: "onChange",
      type: "(value: number) => void",
      description: "Called with the committed number, or NaN when the field is emptied.",
    },
    { name: "minValue", type: "number", description: "The smallest allowed number." },
    { name: "maxValue", type: "number", description: "The largest allowed number." },
    { name: "step", type: "number", default: "1", description: "The amount the arrows add." },
    {
      name: "formatOptions",
      type: "Intl.NumberFormatOptions",
      description:
        "Currency, percent and digit options; they also decide which characters can be typed.",
    },
    {
      name: "locale",
      type: "string",
      default: "the I18nProvider locale",
      description: "The locale that parses and formats the text.",
    },
    {
      name: "commitBehavior",
      type: '"snap" | "validate"',
      default: '"snap"',
      description: "Clamp and round on commit, or keep the value and report it invalid.",
    },
    { name: "isDisabled", type: "boolean", default: "false", description: "Disables the field." },
    {
      name: "isReadOnly",
      type: "boolean",
      default: "false",
      description: "Shows the number but refuses edits.",
    },
    {
      name: "isRequired",
      type: "boolean",
      default: "false",
      description: "Marks the field required.",
    },
    {
      name: "isInvalid",
      type: "boolean",
      default: "false",
      description: "Marks the field invalid.",
    },
    {
      name: "validate",
      type: "(value: number) => string | string[] | true | null | undefined",
      description: "Returns the error message for a number that is not acceptable.",
    },
    {
      name: "autoFocus",
      type: "boolean",
      default: "false",
      description: "Focuses the input on mount.",
    },
    { name: "aria-label", type: "string", description: "Names the field when there is no Label." },
    { name: "aria-labelledby", type: "string", description: "Id of the element naming the field." },
    {
      name: "aria-describedby",
      type: "string",
      description: "Id of an element describing the field.",
    },
    {
      name: "slot",
      type: "string | null",
      description: "Names the slot of NumberFieldContext to read.",
    },
    { name: "id", type: "string", description: "Element id." },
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
      default: '"flex-col"',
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
        "Label, Group with Input and Buttons in the increment and decrement slots, description, FieldError.",
    },
    { name: "ref", type: "Ref<DirectHandle>", description: "The field's host element." },
  ],
  renderProps: [
    { name: "isFocusWithin", type: "boolean", description: "A part of the field holds focus." },
    { name: "isDisabled", type: "boolean", description: "The field is disabled." },
    { name: "isInvalid", type: "boolean", description: "The value is invalid." },
    { name: "isReadOnly", type: "boolean", description: "The field is read only." },
    { name: "isRequired", type: "boolean", description: "The field is required." },
  ],
  dataAttributes: [
    { name: "data-focus-within", description: "Present while a part of the field holds focus." },
    { name: "data-disabled", description: "Present while disabled." },
    { name: "data-invalid", description: "Present while invalid." },
    { name: "data-readonly", description: "Present while read only." },
    { name: "data-required", description: "Present while required." },
  ],
  keys: [
    { key: "ArrowUp / ArrowDown", action: "Adds or subtracts one step." },
    { key: "PageUp / PageDown", action: "Adds or subtracts ten steps." },
    { key: "Home / End", action: "Jumps to the minimum or maximum, when set." },
    { key: "Enter", action: "Commits the typed text." },
  ],
  a11y: {
    role: "spinbutton",
    name: "Label, aria-label or aria-labelledby",
    states: ["disabled"],
    notes: [
      "The value is the text shown, formatted for the locale.",
      "The Buttons in the increment and decrement slots are named Increase and Decrease and stay out of the Tab order.",
    ],
  },
  source: `const Demo = () => (
  <NumberField defaultValue={3} minValue={0} maxValue={10}>
    <Label>Quantity</Label>
    <Group>
      <Input />
      <Button slot="decrement">
        <Icon name="minus" />
      </Button>
      <Button slot="increment">
        <Icon name="plus" />
      </Button>
    </Group>
    <Text slot="description">Between 0 and 10</Text>
    <FieldError />
  </NumberField>
);`,
};

export default doc;
