import type { ComponentDoc } from "../shared/doc.ts";
import { ColorArea, ColorThumb } from "@synthryn/sytui";

// #region demo
const Demo = () => (
  <ColorArea
    defaultValue="hsb(210, 70%, 80%)"
    colorSpace="hsb"
    xChannel="saturation"
    yChannel="brightness"
  >
    <ColorThumb />
  </ColorArea>
);
// #endregion

// #region variant: Red and green
const RedAndGreen = () => (
  <ColorArea defaultValue="#336699" xChannel="red" yChannel="green">
    <ColorThumb />
  </ColorArea>
);
// #endregion

// #region variant: Disabled
const DisabledExample = () => (
  <ColorArea defaultValue="#336699" isDisabled>
    <ColorThumb />
  </ColorArea>
);
// #endregion

const doc: ComponentDoc = {
  name: "ColorArea",
  slug: "color-area",
  group: "Color",
  stage: "center",
  description:
    "Changes two channels of a colour at once on a plane painted with their gradient (smooth on Kitty graphics, one colour per cell otherwise). A press picks the colour under the pointer and the thumb follows the pointer until release.",
  Demo,
  variants: [
    {
      title: "Red and green",
      Demo: RedAndGreen,
      source: `const RedAndGreen = () => (
  <ColorArea defaultValue="#336699" xChannel="red" yChannel="green">
    <ColorThumb />
  </ColorArea>
);`,
    },
    {
      title: "Disabled",
      Demo: DisabledExample,
      source: `const DisabledExample = () => (
  <ColorArea defaultValue="#336699" isDisabled>
    <ColorThumb />
  </ColorArea>
);`,
    },
  ],
  props: [
    { name: "value", type: "string | Color", description: "The controlled colour." },
    {
      name: "defaultValue",
      type: "string | Color",
      default: "#ffffff",
      description: "The initial colour when uncontrolled.",
    },
    {
      name: "colorSpace",
      type: '"rgb" | "hsl" | "hsb"',
      default: "the space of the value",
      description: "The space of the two channels; the value is converted to it.",
    },
    {
      name: "xChannel",
      type: "ColorChannel",
      description: "The channel on the horizontal axis; by default the first of the space.",
    },
    {
      name: "yChannel",
      type: "ColorChannel",
      description: "The channel on the vertical axis, rising upward; by default the second.",
    },
    {
      name: "onChange",
      type: "(color: Color) => void",
      description: "Called with each distinct colour while the thumb moves.",
    },
    {
      name: "onChangeEnd",
      type: "(color: Color) => void",
      description: "Called once when a drag or a key press ends.",
    },
    { name: "isDisabled", type: "boolean", default: "false", description: "Disables the area." },
    {
      name: "locale",
      type: "string",
      default: "the I18nProvider locale",
      description: "The locale that formats the channel values and names the colour.",
    },
    {
      name: "aria-label",
      type: "string",
      default: "the two channel names",
      description: "Names the area and its thumb.",
    },
    { name: "aria-labelledby", type: "string", description: "Id of the element naming the area." },
    { name: "aria-describedby", type: "string", description: "Id of an element describing it." },
    {
      name: "slot",
      type: "string | null",
      description: "Names the slot of ColorAreaContext to read.",
    },
    { name: "id", type: "string", description: "Element id." },
    {
      name: "className",
      type: "string | (values) => string",
      default: '"relative flex-col w-full max-w-[256px] h-[192px]"',
      description:
        "A string adds to the default utilities; a function replaces them. Keep the height at twelve rows, one per gradient.",
    },
    {
      name: "style",
      type: "CSSProperties | (values) => CSSProperties",
      description: "Inline declarations.",
    },
    {
      name: "children",
      type: "ReactNode | (values) => ReactNode",
      description: "A ColorThumb.",
    },
    { name: "ref", type: "Ref<DirectHandle>", description: "The area's host element." },
  ],
  renderProps: [
    { name: "isHovered", type: "boolean", description: "The pointer is over the area." },
    { name: "isDisabled", type: "boolean", description: "The area is disabled." },
    { name: "isDragging", type: "boolean", description: "A press is moving the thumb." },
    { name: "color", type: "Color", description: "The colour the area holds." },
  ],
  dataAttributes: [
    { name: "data-hovered", description: "Present while the pointer is over the area." },
    { name: "data-disabled", description: "Present while disabled." },
    { name: "data-dragging", description: "Present while a press is moving the thumb." },
  ],
  keys: [
    { key: "ArrowRight / ArrowLeft", action: "Raises or lowers the horizontal channel by a step." },
    { key: "ArrowUp / ArrowDown", action: "Raises or lowers the vertical channel by a step." },
    { key: "Shift + Arrow", action: "Moves by a page instead of a step." },
    { key: "PageUp / PageDown", action: "Raises or lowers the vertical channel by a page." },
    { key: "Home / End", action: "Lowers or raises the horizontal channel by a page." },
  ],
  a11y: {
    role: "slider",
    name: "aria-label or the two channel names",
    states: ["disabled"],
    notes: [
      "The thumb is one two-dimensional slider (aria-roledescription `2D slider`); its value text names both channels and the colour.",
      "In a right-to-left locale the horizontal axis is mirrored: its maximum is on the left, and ArrowLeft raises it.",
    ],
  },
  source: `const Demo = () => (
  <ColorArea
    defaultValue="hsb(210, 70%, 80%)"
    colorSpace="hsb"
    xChannel="saturation"
    yChannel="brightness"
  >
    <ColorThumb />
  </ColorArea>
);`,
};

export default doc;
