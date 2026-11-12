import { createElement } from "react";
import type { ComponentDoc } from "../shared/doc.ts";
import { ColorThumb } from "../color-thumb/color-thumb.ts";
import { Label } from "../label/label.ts";
import { SliderOutput, SliderTrack } from "../slider/slider.ts";
import { ColorSlider } from "./color-slider.ts";

// #region demo
const Demo = () =>
  createElement(
    ColorSlider,
    {
      channel: "hue",
      defaultValue: "hsl(210, 100%, 50%)",
      className: "flex flex-col w-full gap-1",
    },
    createElement(
      "view",
      { className: "flex justify-between" },
      createElement(Label, null, "Hue"),
      createElement(SliderOutput),
    ),
    createElement(SliderTrack, null, createElement(ColorThumb)),
  );
// #endregion

const variant = (props: Record<string, unknown>) => () =>
  createElement(
    ColorSlider,
    { channel: "saturation", defaultValue: "hsl(210, 80%, 50%)", ...props },
    createElement(SliderTrack, null, createElement(ColorThumb)),
  );

export default {
  name: "ColorSlider",
  slug: "color-slider",
  group: "Color",
  description:
    "Changes one channel of a colour along a track painted with that channel's gradient, one colour per cell. Its slider is the plain Slider track and thumb with a ColorThumb that shows the colour.",
  Demo,
  variants: [
    { title: "Saturation", Demo: variant({ "aria-label": "Saturation" }) },
    { title: "Alpha", Demo: variant({ channel: "alpha", "aria-label": "Opacity" }) },
    { title: "Vertical", Demo: variant({ orientation: "vertical", "aria-label": "Saturation" }) },
    { title: "Disabled", Demo: variant({ isDisabled: true, "aria-label": "Saturation" }) },
  ],
  props: [
    {
      name: "channel",
      type: '"hue" | "saturation" | "lightness" | "brightness" | "red" | "green" | "blue" | "alpha"',
      description: "The channel the slider changes.",
    },
    {
      name: "colorSpace",
      type: '"rgb" | "hsl" | "hsb"',
      default: "the space of the value",
      description:
        "The space of the channel; the value is converted to it. A value without the channel (hue on an RGB colour) is converted to the channel's usual space.",
    },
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
      description: "Called with each distinct colour while the thumb moves.",
    },
    {
      name: "onChangeEnd",
      type: "(color: Color) => void",
      description: "Called once when a drag or a key press ends.",
    },
    {
      name: "orientation",
      type: '"horizontal" | "vertical"',
      default: '"horizontal"',
      description:
        "The direction of the track; a vertical track runs from the bottom up, and a horizontal one runs from the right in a right-to-left locale.",
    },
    {
      name: "locale",
      type: "string",
      default: "the I18nProvider locale",
      description: "The locale that formats the value and names the colour.",
    },
    { name: "isDisabled", type: "boolean", default: "false", description: "Disables the slider." },
    {
      name: "aria-label",
      type: "string",
      default: "the channel name",
      description: "Names the slider when there is no Label.",
    },
    {
      name: "aria-labelledby",
      type: "string",
      description: "Id of the element naming the slider.",
    },
    { name: "aria-describedby", type: "string", description: "Id of an element describing it." },
    {
      name: "slot",
      type: "string | null",
      description: "Names the slot of ColorSliderContext to read.",
    },
    { name: "id", type: "string", description: "Element id." },
    {
      name: "className",
      type: "string | (values) => string",
      default: '"flex-col w-full"',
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
      description: "Label, SliderOutput and a SliderTrack holding a ColorThumb.",
    },
    { name: "ref", type: "Ref<DirectHandle>", description: "The slider's host element." },
  ],
  renderProps: [
    { name: "orientation", type: '"horizontal" | "vertical"', description: "The track direction." },
    { name: "isDisabled", type: "boolean", description: "The slider is disabled." },
    { name: "color", type: "Color", description: "The colour the slider holds." },
  ],
  dataAttributes: [
    { name: "data-orientation", description: "`horizontal` or `vertical`." },
    { name: "data-disabled", description: "Present while disabled." },
  ],
  keys: [
    { key: "ArrowRight / ArrowUp", action: "Raises the channel by one step." },
    { key: "ArrowLeft / ArrowDown", action: "Lowers the channel by one step." },
    { key: "Shift + Arrow", action: "Moves by a page instead of a step." },
    { key: "PageUp / PageDown", action: "Moves the channel by a page." },
    { key: "Home / End", action: "Moves the channel to its minimum or maximum." },
  ],
  a11y: {
    role: "slider",
    name: "Label, aria-label or aria-labelledby; the channel name by default",
    states: ["disabled"],
    notes: [
      "The thumb's value text is the formatted channel value and the colour's name, such as `210°, vibrant blue`.",
      "A horizontal slider in a right-to-left locale mirrors its keys and its gradient.",
    ],
  },
  source: `const Demo = () =>
  createElement(
    ColorSlider,
    {
      channel: "hue",
      defaultValue: "hsl(210, 100%, 50%)",
      className: "flex flex-col w-full gap-1",
    },
    createElement(
      "view",
      { className: "flex justify-between" },
      createElement(Label, null, "Hue"),
      createElement(SliderOutput),
    ),
    createElement(SliderTrack, null, createElement(ColorThumb)),
  );`,
} satisfies ComponentDoc;
