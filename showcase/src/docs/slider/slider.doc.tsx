import type { ComponentDoc } from "../shared/doc.ts";
import { Label, Slider, SliderOutput, SliderThumb, SliderTrack } from "@synthryn/sytui";

// #region demo
const Demo = () => (
  <Slider defaultValue={40} minValue={0} maxValue={100} className="flex flex-col w-full gap-[8px]">
    <div className="flex justify-between">
      <Label>Volume</Label>
      <SliderOutput />
    </div>
    <SliderTrack>
      <SliderThumb />
    </SliderTrack>
  </Slider>
);
// #endregion

// #region variant: Range
const RangeExample = () => (
  <Slider defaultValue={[20, 70]} aria-label="Price">
    <SliderTrack>
      <SliderThumb index={0} aria-label="Minimum" />
      <SliderThumb index={1} aria-label="Maximum" />
    </SliderTrack>
  </Slider>
);
// #endregion

// #region variant: Vertical
const VerticalExample = () => (
  <Slider defaultValue={60} orientation="vertical" aria-label="Level">
    <SliderTrack>
      <SliderThumb />
    </SliderTrack>
  </Slider>
);
// #endregion

// #region variant: Disabled
const DisabledExample = () => (
  <Slider defaultValue={30} isDisabled aria-label="Locked">
    <SliderTrack>
      <SliderThumb />
    </SliderTrack>
  </Slider>
);
// #endregion

const doc: ComponentDoc = {
  name: "Slider",
  slug: "slider",
  group: "Number",
  description:
    "Picks a number or a range by dragging a thumb along a track or stepping it with the keys. The pointer reads the cell it is over, so the value moves in whole cells.",
  Demo,
  variants: [
    {
      title: "Range",
      Demo: RangeExample,
      source: `const RangeExample = () => (
  <Slider defaultValue={[20, 70]} aria-label="Price">
    <SliderTrack>
      <SliderThumb index={0} aria-label="Minimum" />
      <SliderThumb index={1} aria-label="Maximum" />
    </SliderTrack>
  </Slider>
);`,
    },
    {
      title: "Vertical",
      Demo: VerticalExample,
      source: `const VerticalExample = () => (
  <Slider defaultValue={60} orientation="vertical" aria-label="Level">
    <SliderTrack>
      <SliderThumb />
    </SliderTrack>
  </Slider>
);`,
    },
    {
      title: "Disabled",
      Demo: DisabledExample,
      source: `const DisabledExample = () => (
  <Slider defaultValue={30} isDisabled aria-label="Locked">
    <SliderTrack>
      <SliderThumb />
    </SliderTrack>
  </Slider>
);`,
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
  source: `const Demo = () => (
  <Slider defaultValue={40} minValue={0} maxValue={100} className="flex flex-col w-full gap-[8px]">
    <div className="flex justify-between">
      <Label>Volume</Label>
      <SliderOutput />
    </div>
    <SliderTrack>
      <SliderThumb />
    </SliderTrack>
  </Slider>
);`,
};

export default doc;
