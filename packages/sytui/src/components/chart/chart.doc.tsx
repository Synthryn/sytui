import type { ComponentDoc } from "../shared/doc.ts";
import { Chart } from "./chart.ts";

// #region demo
const point = (label: string, value: number) => ({ id: label, label, value });

const series = [
  {
    id: "visits",
    label: "Visits",
    kind: "area",
    points: [
      point("Mon", 120),
      point("Tue", 180),
      point("Wed", 150),
      point("Thu", 240),
      point("Fri", 310),
      point("Sat", 260),
      point("Sun", 330),
    ],
  },
  {
    id: "signups",
    label: "Sign-ups",
    kind: "line",
    points: [
      point("Mon", 40),
      point("Tue", 90),
      point("Wed", 70),
      point("Thu", 130),
      point("Fri", 210),
      point("Sat", 170),
      point("Sun", 250),
    ],
  },
] as const;

const Demo = () => (
  <Chart
    label="Traffic this week"
    series={series}
    width={64}
    height={12}
    mode="blocks"
    profile="auto"
    showAxes
    showLegend
  />
);
// #endregion

// #region variant: Plot
const PlotExample = () => (
  <Chart
    label="Load"
    series={[{ id: "load", kind: "line", points: [{ value: 1 }, { value: 4 }, { value: 2 }] }]}
    mode="blocks"
    profile="auto"
    width={20}
    height={4}
  />
);
// #endregion

// #region variant: Empty
const EmptyExample = () => <Chart label="Nothing" points={[]} />;
// #endregion

export default {
  name: "Chart",
  slug: "chart",
  group: "Media",
  description:
    "Bars, lines or areas as text rows, a cell plot, or a vector canvas on Kitty graphics terminals.",
  Demo,
  variants: [
    {
      title: "Plot",
      Demo: PlotExample,
      source: `const PlotExample = () => (
  <Chart
    label="Load"
    series={[{ id: "load", kind: "line", points: [{ value: 1 }, { value: 4 }, { value: 2 }] }]}
    mode="blocks"
    profile="auto"
    width={20}
    height={4}
  />
);`,
    },
    {
      title: "Empty",
      Demo: EmptyExample,
      source: `const EmptyExample = () => <Chart label="Nothing" points={[]} />;`,
    },
  ],
  props: [
    { name: "id", type: "string", description: "Element id." },
    { name: "points", type: "readonly ChartPointInput[]", description: "One bar series." },
    {
      name: "series",
      type: "readonly ChartSeriesInput[]",
      description: "Bar, line or area series; wins over `points`.",
    },
    {
      name: "model",
      type: "ChartModel",
      description: "A model from `normalizeChart`; wins over both.",
    },
    { name: "label", type: "string", default: '"chart"', description: "Accessible name." },
    { name: "width", type: "number", default: "40", description: "Width in cells, 1 to 512." },
    {
      name: "height",
      type: "number",
      description: "Plot height in cells; 1 for rows, 8 for plots.",
    },
    {
      name: "maxValue",
      type: "number",
      description: "Fixed top of the bar scale of the compact rows.",
    },
    { name: "valueSuffix", type: "string", description: "Appended to every value." },
    {
      name: "emptyLabel",
      type: "string",
      default: '"no data"',
      description: "Shown when no point is valid.",
    },
    {
      name: "invalidLabel",
      type: "string",
      default: '"invalid data"',
      description: "Shown when every point was rejected.",
    },
    {
      name: "filteredLabel",
      type: "string",
      default: '"filtered data"',
      description: "Shown when points were dropped.",
    },
    { name: "maxInputPoints", type: "number", description: "Points read before decimation." },
    { name: "maxOutputPoints", type: "number", description: "Points kept after decimation." },
    {
      name: "showValues",
      type: "boolean",
      default: "true",
      description: "Compact rows show each value.",
    },
    {
      name: "cellFallback",
      type: "ReactNode",
      description: "What the cell route shows in place of the generated rows.",
    },
    {
      name: "mode",
      type: '"blocks" | "braille" | "text" | "table"',
      description: "Draws a cell plot instead of compact rows.",
    },
    {
      name: "profile",
      type: '"paint" | "auto" | "cell" | ChartUnicodeProfile',
      description:
        "`paint` and `auto` draw a vector canvas on graphics terminals; `cell` forces the plot. With a `mode` other than `table` and no `cellFallback` the plot is labelled on both routes: values at the y ticks and point labels under it.",
    },
    {
      name: "unicodeProfile",
      type: "ChartUnicodeProfile",
      description: "Glyph set of the cell plot.",
    },
    { name: "maxRows", type: "number", description: "Caps the rows of the cell plot." },
    { name: "showAxes", type: "boolean", description: "Draws axes on the plot routes." },
    {
      name: "showLegend",
      type: "boolean",
      description:
        "Draws a legend: on the first row of the cell plot, or as swatches on a row of its own above a labelled plot.",
    },
    {
      name: "className",
      type: "string | (values) => string",
      default: '"flex-col overflow-hidden"',
      description: "Replaces the default utilities.",
    },
    {
      name: "style",
      type: "CSSProperties | (values) => CSSProperties",
      description: "Inline declarations.",
    },
    { name: "ref", type: "Ref<DirectHandle>", description: "The chart's host element." },
  ],
  renderProps: [
    { name: "isEmpty", type: "boolean", description: "The model has no valid point." },
    { name: "isInvalid", type: "boolean", description: "Every point was rejected." },
  ],
  dataAttributes: [{ name: "data-empty", description: "Present when there is no data." }],
  keys: [],
  a11y: {
    role: "chart",
    name: "label",
    states: [],
    notes: [
      "The value is a text summary of every point, so the data is readable without the picture.",
    ],
  },
  source: `const point = (label: string, value: number) => ({ id: label, label, value });

const series = [
  {
    id: "visits",
    label: "Visits",
    kind: "area",
    points: [
      point("Mon", 120),
      point("Tue", 180),
      point("Wed", 150),
      point("Thu", 240),
      point("Fri", 310),
      point("Sat", 260),
      point("Sun", 330),
    ],
  },
  {
    id: "signups",
    label: "Sign-ups",
    kind: "line",
    points: [
      point("Mon", 40),
      point("Tue", 90),
      point("Wed", 70),
      point("Thu", 130),
      point("Fri", 210),
      point("Sat", 170),
      point("Sun", 250),
    ],
  },
] as const;

const Demo = () => (
  <Chart
    label="Traffic this week"
    series={series}
    width={64}
    height={12}
    mode="blocks"
    profile="auto"
    showAxes
    showLegend
  />
);`,
} satisfies ComponentDoc;
