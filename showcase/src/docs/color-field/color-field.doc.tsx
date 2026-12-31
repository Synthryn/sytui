import type { ComponentDoc } from "../shared/doc.ts";
import {
  ColorField,
  ColorPicker,
  ColorSwatch,
  FieldError,
  Group,
  Input,
  Label,
  Text,
} from "@synthryn/sytui";

// #region demo
const Demo = () => (
  <ColorPicker defaultValue="#e5484d">
    <ColorField isRequired>
      <Label>Accent colour</Label>
      <Group>
        <ColorSwatch />
        <Input />
      </Group>
      <Text slot="description">Type a hex code or a CSS colour name such as tomato.</Text>
      <FieldError />
    </ColorField>
  </ColorPicker>
);
// #endregion

// #region variant: Hue channel
const HueChannel = () => (
  <ColorField aria-label="Accent" channel="hue" defaultValue="hsl(210, 80%, 50%)">
    <Input />
  </ColorField>
);
// #endregion

// #region variant: Empty
const EmptyExample = () => (
  <ColorField aria-label="Accent" defaultValue={null}>
    <Input />
  </ColorField>
);
// #endregion

// #region variant: Invalid
const InvalidExample = () => (
  <ColorField defaultValue="#e5484d" aria-label="Accent" isInvalid>
    <Input />
  </ColorField>
);
// #endregion

// #region variant: Read only
const ReadOnly = () => (
  <ColorField defaultValue="#e5484d" aria-label="Accent" isReadOnly>
    <Input />
  </ColorField>
);
// #endregion

// #region variant: Disabled
const DisabledExample = () => (
  <ColorField defaultValue="#e5484d" aria-label="Accent" isDisabled>
    <Input />
  </ColorField>
);
// #endregion

const doc: ComponentDoc = {
  name: "ColorField",
  slug: "color-field",
  group: "Color",
  description:
    "A text field for a colour: a hex field by default, or a number field for one channel with `channel`. The text commits on blur or Enter.",
  Demo,
  variants: [
    {
      title: "Hue channel",
      Demo: HueChannel,
      source: `const HueChannel = () => (
  <ColorField aria-label="Accent" channel="hue" defaultValue="hsl(210, 80%, 50%)">
    <Input />
  </ColorField>
);`,
    },
    {
      title: "Empty",
      Demo: EmptyExample,
      source: `const EmptyExample = () => (
  <ColorField aria-label="Accent" defaultValue={null}>
    <Input />
  </ColorField>
);`,
    },
    {
      title: "Invalid",
      Demo: InvalidExample,
      source: `const InvalidExample = () => (
  <ColorField defaultValue="#e5484d" aria-label="Accent" isInvalid>
    <Input />
  </ColorField>
);`,
    },
    {
      title: "Read only",
      Demo: ReadOnly,
      source: `const ReadOnly = () => (
  <ColorField defaultValue="#e5484d" aria-label="Accent" isReadOnly>
    <Input />
  </ColorField>
);`,
    },
    {
      title: "Disabled",
      Demo: DisabledExample,
      source: `const DisabledExample = () => (
  <ColorField defaultValue="#e5484d" aria-label="Accent" isDisabled>
    <Input />
  </ColorField>
);`,
    },
  ],
  props: [
    {
      name: "value",
      type: "string | Color | null",
      description: "The controlled colour; `null` is an empty field.",
    },
    {
      name: "defaultValue",
      type: "string | Color | null",
      description: "The initial colour when uncontrolled.",
    },
    {
      name: "onChange",
      type: "(color: Color | null) => void",
      description: "Called with the committed colour, `null` when the field is emptied.",
    },
    {
      name: "channel",
      type: "ColorChannel",
      description: "Edits one channel as a number; without it the field edits a hex colour.",
    },
    {
      name: "colorSpace",
      type: '"rgb" | "hsl" | "hsb"',
      default: "RGB for red, green and blue; HSB for brightness; HSL otherwise",
      description: "The space of `channel`.",
    },
    {
      name: "locale",
      type: "string",
      default: "the I18nProvider locale",
      description: "The locale that parses and formats a channel and names it.",
    },
    { name: "isDisabled", type: "boolean", default: "false", description: "Disables the field." },
    {
      name: "isReadOnly",
      type: "boolean",
      default: "false",
      description: "Keeps the text selectable but not editable.",
    },
    {
      name: "isRequired",
      type: "boolean",
      default: "false",
      description: "Marks the field as required.",
    },
    {
      name: "isInvalid",
      type: "boolean",
      description: "Marks the field invalid; it takes over from `validate`.",
    },
    {
      name: "validate",
      type: "(color: Color | null) => string | string[] | true | null | undefined",
      description: "Returns an error message (or several) for a colour that should be invalid.",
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
      name: "autoFocus",
      type: "boolean",
      default: "false",
      description: "Focuses the input on mount.",
    },
    {
      name: "aria-label",
      type: "string",
      description: "Names the field when there is no Label.",
    },
    { name: "aria-labelledby", type: "string", description: "Id of the element naming the field." },
    { name: "aria-describedby", type: "string", description: "Id of an element describing it." },
    {
      name: "slot",
      type: "string | null",
      description: "Names the slot of ColorFieldContext to read.",
    },
    { name: "id", type: "string", description: "Element id." },
    {
      name: "className",
      type: "string | (values) => string",
      default: '"flex-col w-full"',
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
      description: "Label, Input, a Text slot=description and FieldError.",
    },
    { name: "ref", type: "Ref<DirectHandle>", description: "The field's root element." },
  ],
  renderProps: [
    { name: "isFocusWithin", type: "boolean", description: "A part of the field holds focus." },
    { name: "isDisabled", type: "boolean", description: "The field is disabled." },
    { name: "isInvalid", type: "boolean", description: "The field is invalid." },
    { name: "isReadOnly", type: "boolean", description: "The field is read only." },
    { name: "isRequired", type: "boolean", description: "The field is required." },
    { name: "isEmpty", type: "boolean", description: "The input has no text." },
  ],
  dataAttributes: [
    { name: "data-focus-within", description: "Present while a part of the field holds focus." },
    { name: "data-disabled", description: "Present while disabled." },
    { name: "data-invalid", description: "Present while invalid." },
    { name: "data-readonly", description: "Present while read only." },
    { name: "data-required", description: "Present while required." },
    { name: "data-empty", description: "Present while the input has no text." },
  ],
  keys: [
    { key: "ArrowUp / ArrowDown", action: "Raises or lowers the colour or channel by one step." },
    { key: "Shift + Arrow", action: "Moves a channel by a page instead of a step." },
    { key: "PageUp / PageDown", action: "Moves a channel by a page." },
    { key: "Home / End", action: "Jumps a channel to its minimum or maximum." },
    { key: "Enter", action: "Commits the typed text." },
  ],
  a11y: {
    role: "textbox",
    name: "Label, aria-label or aria-labelledby; with `channel`, a spinbutton named by the channel",
    states: ["disabled", "invalid", "readonly", "required"],
    notes: [
      "A hex field accepts partial entries and commits a whole colour on blur or Enter.",
      "With `channel` the input is a spinbutton and its text is parsed and formatted by locale.",
    ],
  },
  source: `const Demo = () => (
  <ColorPicker defaultValue="#e5484d">
    <ColorField isRequired>
      <Label>Accent colour</Label>
      <Group>
        <ColorSwatch />
        <Input />
      </Group>
      <Text slot="description">Type a hex code or a CSS colour name such as tomato.</Text>
      <FieldError />
    </ColorField>
  </ColorPicker>
);`,
};

export default doc;
