import { Label } from "../label/label.ts";
import type { ComponentDoc } from "../shared/doc.ts";
import { BarTrack } from "../shared/bar-track.ts";
import { ProgressBar } from "./progress-bar.ts";

// #region demo
const Demo = () => <ProgressBar aria-label="Upload" value={42} locale="en-US" />;
// #endregion

// #region variant: Indeterminate
const IndeterminateExample = () => <ProgressBar aria-label="Loading" isIndeterminate />;
// #endregion

// #region variant: Custom value and label
const CustomValueAndLabel = () => (
  <ProgressBar value={3} maxValue={4} valueLabel="3 of 4">
    {({ valueText }) => (
      <view className="flex flex-col">
        <Label>Steps</Label>
        <view className="flex-row gap-1">
          <BarTrack />
          <text>{valueText}</text>
        </view>
      </view>
    )}
  </ProgressBar>
);
// #endregion

// #region variant: ASCII glyphs
const ASCIIGlyphs = () => (
  <ProgressBar aria-label="Plain" value={60} glyphs="ascii" barWidth={10} />
);
// #endregion

export default {
  name: "ProgressBar",
  slug: "progress-bar",
  group: "Status",
  description:
    "Shows how far a task has come, as a cell-accurate track with its value text. Indeterminate when the amount is unknown.",
  Demo,
  variants: [
    {
      title: "Indeterminate",
      Demo: IndeterminateExample,
      source: `const IndeterminateExample = () => <ProgressBar aria-label="Loading" isIndeterminate />;`,
    },
    {
      title: "Custom value and label",
      Demo: CustomValueAndLabel,
      source: `const CustomValueAndLabel = () => (
  <ProgressBar value={3} maxValue={4} valueLabel="3 of 4">
    {({ valueText }) => (
      <view className="flex flex-col">
        <Label>Steps</Label>
        <view className="flex-row gap-1">
          <BarTrack />
          <text>{valueText}</text>
        </view>
      </view>
    )}
  </ProgressBar>
);`,
    },
    {
      title: "ASCII glyphs",
      Demo: ASCIIGlyphs,
      source: `const ASCIIGlyphs = () => (
  <ProgressBar aria-label="Plain" value={60} glyphs="ascii" barWidth={10} />
);`,
    },
  ],
  props: [
    { name: "id", type: "string", description: "Element id." },
    {
      name: "value",
      type: "number",
      default: "0",
      description: "Current value, clamped to the range.",
    },
    { name: "minValue", type: "number", default: "0", description: "Start of the range." },
    { name: "maxValue", type: "number", default: "100", description: "End of the range." },
    {
      name: "isIndeterminate",
      type: "boolean",
      default: "false",
      description: "The amount is unknown: no value is published and the track shows a marker.",
    },
    {
      name: "valueLabel",
      type: "ReactNode",
      description: "Replaces the formatted value; a string is also the accessible value text.",
    },
    {
      name: "formatOptions",
      type: "Intl.NumberFormatOptions",
      default: '{ style: "percent" }',
      description: "How the value text is formatted.",
    },
    {
      name: "locale",
      type: "string",
      description: "Locale of the value text; default is the `I18nProvider` locale.",
    },
    { name: "barWidth", type: "number", default: "20", description: "Cells of the default track." },
    {
      name: "glyphs",
      type: '"block" | "ascii"',
      default: '"block"',
      description: "Fill with eighth-cell block glyphs or with plain ASCII.",
    },
    { name: "aria-label", type: "string", description: "Names the bar when no Label is rendered." },
    { name: "aria-labelledby", type: "string", description: "Id of the element naming the bar." },
    {
      name: "aria-describedby",
      type: "string",
      description: "Id of the element describing the bar.",
    },
    {
      name: "className",
      type: "string | (values) => string",
      default: '"flex flex-row gap-1"',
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
      default: "track and value text",
      description: "Replaces the default layout; compose Label and BarTrack.",
    },
    { name: "ref", type: "Ref<DirectHandle>", description: "The bar's host element." },
  ],
  renderProps: [
    {
      name: "percentage",
      type: "number | undefined",
      description: "0 to 100; undefined while indeterminate.",
    },
    {
      name: "valueText",
      type: "string",
      description: "The formatted value; empty while indeterminate.",
    },
    { name: "isIndeterminate", type: "boolean", description: "The amount is unknown." },
  ],
  dataAttributes: [{ name: "data-indeterminate", description: "Present while indeterminate." }],
  keys: [],
  a11y: {
    role: "progressbar",
    name: "aria-label, or a rendered Label",
    states: [],
    notes: [
      "The value text is aria-valuetext, else the value; an indeterminate bar publishes none.",
      "The host publishes the value as the node's value; min and max stay aria props.",
    ],
  },
  source: `const Demo = () => <ProgressBar aria-label="Upload" value={42} locale="en-US" />;`,
} satisfies ComponentDoc;
