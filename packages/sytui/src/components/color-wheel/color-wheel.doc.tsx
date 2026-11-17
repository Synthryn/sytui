import type { ComponentDoc } from "../shared/doc.ts";
import { ColorThumb } from "../color-thumb/color-thumb.ts";
import { ColorWheel, ColorWheelTrack } from "./color-wheel.ts";

// #region demo
const Demo = () => (
  <ColorWheel defaultValue="hsl(210, 100%, 50%)" aria-label="Hue">
    <ColorWheelTrack />
    <ColorThumb />
  </ColorWheel>
);
// #endregion

// #region variant: Thin ring
const ThinRing = () => (
  <ColorWheel defaultValue="hsl(30, 100%, 50%)" aria-label="Hue" outerRadius={64} innerRadius={40}>
    <ColorWheelTrack />
    <ColorThumb />
  </ColorWheel>
);
// #endregion

// #region variant: Disabled
const DisabledExample = () => (
  <ColorWheel defaultValue="hsl(30, 100%, 50%)" aria-label="Hue" isDisabled>
    <ColorWheelTrack />
    <ColorThumb />
  </ColorWheel>
);
// #endregion

export default {
  name: "ColorWheel",
  slug: "color-wheel",
  group: "Color",
  description:
    "Changes the hue of a colour on a ring painted with every hue (smooth on Kitty graphics, one colour per cell otherwise). A press on the ring picks the hue under the pointer and the thumb follows the pointer until release.",
  Demo,
  variants: [
    {
      title: "Thin ring",
      Demo: ThinRing,
      source: `const ThinRing = () => (
  <ColorWheel defaultValue="hsl(30, 100%, 50%)" aria-label="Hue" outerRadius={64} innerRadius={40}>
    <ColorWheelTrack />
    <ColorThumb />
  </ColorWheel>
);`,
    },
    {
      title: "Disabled",
      Demo: DisabledExample,
      source: `const DisabledExample = () => (
  <ColorWheel defaultValue="hsl(30, 100%, 50%)" aria-label="Hue" isDisabled>
    <ColorWheelTrack />
    <ColorThumb />
  </ColorWheel>
);`,
    },
  ],
  props: [
    { name: "value", type: "string | Color", description: "The controlled colour." },
    {
      name: "defaultValue",
      type: "string | Color",
      default: "red",
      description: "The initial colour when uncontrolled.",
    },
    {
      name: "onChange",
      type: "(color: Color) => void",
      description: "Called with each distinct hue while the thumb moves.",
    },
    {
      name: "onChangeEnd",
      type: "(color: Color) => void",
      description: "Called once when a drag or a key press ends.",
    },
    {
      name: "outerRadius",
      type: "number",
      default: "96",
      description: "Outer radius of the ring in pixels: 8 per column and 16 per row.",
    },
    {
      name: "innerRadius",
      type: "number",
      default: "48",
      description: "Inner radius of the ring in pixels; it must be smaller than the outer one.",
    },
    { name: "isDisabled", type: "boolean", default: "false", description: "Disables the wheel." },
    {
      name: "locale",
      type: "string",
      default: "the I18nProvider locale",
      description: "The locale that formats the hue and names the colour.",
    },
    {
      name: "aria-label",
      type: "string",
      default: "the hue channel name",
      description: "Names the wheel and its thumb.",
    },
    { name: "aria-labelledby", type: "string", description: "Id of the element naming the wheel." },
    { name: "aria-describedby", type: "string", description: "Id of an element describing it." },
    {
      name: "slot",
      type: "string | null",
      description: "Names the slot of ColorWheelContext to read.",
    },
    { name: "id", type: "string", description: "Element id." },
    {
      name: "className",
      type: "string | (values) => string",
      description:
        "Replaces the default utilities, which size the box to the ring: keep its size to the radii.",
    },
    {
      name: "style",
      type: "CSSProperties | (values) => CSSProperties",
      description: "Inline declarations.",
    },
    {
      name: "children",
      type: "ReactNode | (values) => ReactNode",
      description: "A ColorWheelTrack and a ColorThumb.",
    },
    { name: "ref", type: "Ref<DirectHandle>", description: "The wheel's host element." },
  ],
  renderProps: [
    { name: "isHovered", type: "boolean", description: "The pointer is over the wheel." },
    { name: "isDisabled", type: "boolean", description: "The wheel is disabled." },
    { name: "isDragging", type: "boolean", description: "A press is moving the thumb." },
    { name: "color", type: "Color", description: "The colour the wheel holds." },
  ],
  dataAttributes: [
    { name: "data-hovered", description: "Present while the pointer is over the wheel." },
    { name: "data-disabled", description: "Present while disabled." },
    { name: "data-dragging", description: "Present while a press is moving the thumb." },
  ],
  keys: [
    { key: "ArrowRight / ArrowUp", action: "Raises the hue by one step." },
    { key: "ArrowLeft / ArrowDown", action: "Lowers the hue by one step." },
    { key: "Shift + Arrow", action: "Moves by a page instead of a step." },
    { key: "PageUp / PageDown", action: "Moves the hue by a page." },
    { key: "Home / End", action: "Moves the hue to 0° or to the last step before 360°." },
  ],
  a11y: {
    role: "slider",
    name: "aria-label, aria-labelledby or the hue channel name",
    states: ["disabled"],
    notes: [
      "The thumb is a slider from 0 to 360 whose value text is the hue and its name, such as `210°, vibrant blue`.",
      "The ring is painted, not interactive: a press off the ring is ignored.",
    ],
  },
  source: `const Demo = () => (
  <ColorWheel defaultValue="hsl(210, 100%, 50%)" aria-label="Hue">
    <ColorWheelTrack />
    <ColorThumb />
  </ColorWheel>
);`,
} satisfies ComponentDoc;
