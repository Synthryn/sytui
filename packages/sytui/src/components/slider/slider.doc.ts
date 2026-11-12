import { createElement } from "react";
import type { ComponentDoc } from "../shared/doc.ts";
import { Label } from "../label/label.ts";
import { Slider, SliderOutput, SliderThumb, SliderTrack } from "./slider.ts";

// #region demo
const Demo = () =>
  createElement(
    Slider,
    { defaultValue: 40, minValue: 0, maxValue: 100, className: "flex flex-col w-full gap-1" },
    createElement(
      "view",
      { className: "flex justify-between" },
      createElement(Label, null, "Volume"),
      createElement(SliderOutput),
    ),
    createElement(SliderTrack, null, createElement(SliderThumb)),
  );
// #endregion

export default {
  name: "Slider",
  slug: "slider",
  group: "Number",
  description:
    "Picks a number or a range by dragging a thumb along a track or stepping it with the keys. The pointer reads the cell it is over, so the value moves in whole cells.",
  Demo,
  variants: [
    {
      title: "Range",
      Demo: () =>
        createElement(
          Slider,
          { defaultValue: [20, 70], "aria-label": "Price" },
          createElement(
            SliderTrack,
            null,
            createElement(SliderThumb, { index: 0, "aria-label": "Minimum" }),
            createElement(SliderThumb, { index: 1, "aria-label": "Maximum" }),
          ),
        ),
    },
    {
      title: "Vertical",
      Demo: () =>
        createElement(
          Slider,
          { defaultValue: 60, orientation: "vertical", "aria-label": "Level" },
          createElement(SliderTrack, null, createElement(SliderThumb)),
        ),
    },
    {
      title: "Disabled",
      Demo: () =>
        createElement(
          Slider,
          { defaultValue: 30, isDisabled: true, "aria-label": "Locked" },
          createElement(SliderTrack, null, createElement(SliderThumb)),
        ),
    },
  ],
  props: [
    { name: "value", type: "number | number[]", description: "The controlled value or range." },
    {
      name: "defaultValue",
      type: "number | number[]",
      default: "minValue",
      description: "The initial value or range when uncontrolled; an array adds a thumb per entry.",
    },
    {
      name: "onChange",
      type: "(value) => void",
      description: "Called with each distinct value while the thumb moves.",
    },
    {
      name: "onChangeEnd",
      type: "(value) => void",
      description: "Called once when a drag or a key press ends.",
    },
    { name: "minValue", type: "number", default: "0", description: "The smallest value." },
    { name: "maxValue", type: "number", default: "100", description: "The largest value." },
    { name: "step", type: "number", default: "1", description: "The amount a key moves." },
    {
      name: "orientation",
      type: '"horizontal" | "vertical"',
      default: '"horizontal"',
      description: "The direction of the track; a vertical track runs from the bottom up.",
    },
    {
      name: "formatOptions",
      type: "Intl.NumberFormatOptions",
      description: "Formats the value text, such as a percent.",
    },
    {
      name: "locale",
      type: "string",
      default: "the I18nProvider locale",
      description: "The locale that formats the value text.",
    },
    { name: "isDisabled", type: "boolean", default: "false", description: "Disables the slider." },
    { name: "aria-label", type: "string", description: "Names the slider when there is no Label." },
    {
      name: "aria-labelledby",
      type: "string",
      description: "Id of the element naming the slider.",
    },
    { name: "aria-describedby", type: "string", description: "Id of an element describing it." },
    {
      name: "slot",
      type: "string | null",
      description: "Names the slot of SliderContext to read.",
    },
    { name: "id", type: "string", description: "Element id." },
    {
      name: "className",
      type: "string | (values) => string",
      default: '"flex flex-col w-full"',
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
      description: "Label, SliderOutput and SliderTrack with its SliderThumbs.",
    },
    { name: "ref", type: "Ref<DirectHandle>", description: "The slider's host element." },
  ],
  renderProps: [
    { name: "orientation", type: '"horizontal" | "vertical"', description: "The track direction." },
    { name: "isDisabled", type: "boolean", description: "The slider is disabled." },
  ],
  dataAttributes: [
    { name: "data-orientation", description: "`horizontal` or `vertical`." },
    { name: "data-disabled", description: "Present while disabled." },
  ],
  keys: [
    { key: "ArrowRight / ArrowUp", action: "Moves the thumb up by one step." },
    { key: "ArrowLeft / ArrowDown", action: "Moves the thumb down by one step." },
    { key: "Shift + Arrow", action: "Moves the thumb by a page instead of a step." },
    { key: "PageUp / PageDown", action: "Moves the thumb by a tenth of the range." },
    { key: "Home / End", action: "Moves the thumb to its minimum or maximum." },
  ],
  a11y: {
    role: "slider",
    name: "Label, aria-label or aria-labelledby",
    states: ["disabled", "orientation"],
    notes: [
      "Each thumb is a slider whose value is its formatted text and which publishes the slider's `orientation`.",
      "In a range, give every thumb its own aria-label.",
    ],
  },
  source: `const Demo = () =>
  createElement(
    Slider,
    { defaultValue: 40, minValue: 0, maxValue: 100, className: "flex flex-col w-full gap-1" },
    createElement(
      "view",
      { className: "flex justify-between" },
      createElement(Label, null, "Volume"),
      createElement(SliderOutput),
    ),
    createElement(SliderTrack, null, createElement(SliderThumb)),
  );`,
} satisfies ComponentDoc;
