# Chart

<!-- Generated from chart.doc.tsx by scripts/docs/components.mjs. Do not edit by hand. -->

Group: Media. To see it live, run `npm run showcase` and open **Chart**.

Bars, lines or areas as text rows, a cell plot, or a vector canvas on Kitty graphics terminals.

## Example

```tsx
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
```

### Plot

```tsx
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
```

### Empty

```tsx
const EmptyExample = () => <Chart label="Nothing" points={[]} />;
```

## Props

| Prop | Type | Default | Description |
| --- | --- | --- | --- |
| `id` | `string` |  | Element id. |
| `points` | `readonly ChartPointInput[]` |  | One bar series. |
| `series` | `readonly ChartSeriesInput[]` |  | Bar, line or area series; wins over `points`. |
| `model` | `ChartModel` |  | A model from `normalizeChart`; wins over both. |
| `label` | `string` | `"chart"` | Accessible name. |
| `width` | `number` | `40` | Width in cells, 1 to 512. |
| `height` | `number` |  | Plot height in cells; 1 for rows, 8 for plots. |
| `maxValue` | `number` |  | Fixed top of the bar scale of the compact rows. |
| `valueSuffix` | `string` |  | Appended to every value. |
| `emptyLabel` | `string` | `"no data"` | Shown when no point is valid. |
| `invalidLabel` | `string` | `"invalid data"` | Shown when every point was rejected. |
| `filteredLabel` | `string` | `"filtered data"` | Shown when points were dropped. |
| `maxInputPoints` | `number` |  | Points read before decimation. |
| `maxOutputPoints` | `number` |  | Points kept after decimation. |
| `showValues` | `boolean` | `true` | Compact rows show each value. |
| `cellFallback` | `ReactNode` |  | What the cell route shows in place of the generated rows. |
| `mode` | `"blocks" \| "braille" \| "text" \| "table"` |  | Draws a cell plot instead of compact rows. |
| `profile` | `"paint" \| "auto" \| "cell" \| ChartUnicodeProfile` |  | `paint` and `auto` draw a vector canvas on graphics terminals; `cell` forces the plot. With a `mode` other than `table` and no `cellFallback` the plot is labelled on both routes: values at the y ticks and point labels under it. |
| `unicodeProfile` | `ChartUnicodeProfile` |  | Glyph set of the cell plot. |
| `maxRows` | `number` |  | Caps the rows of the cell plot. |
| `showAxes` | `boolean` |  | Draws axes on the plot routes. |
| `showLegend` | `boolean` |  | Draws a legend: on the first row of the cell plot, or as swatches on a row of its own above a labelled plot. |
| `className` | `string \| (values) => string` | `"flex-col overflow-hidden"` | Replaces the default utilities. |
| `style` | `CSSProperties \| (values) => CSSProperties` |  | Inline declarations. |
| `ref` | `Ref<DirectHandle>` |  | The chart's host element. |

## Render props

| Name | Type | Description |
| --- | --- | --- |
| `isEmpty` | `boolean` | The model has no valid point. |
| `isInvalid` | `boolean` | Every point was rejected. |

## Data attributes

| Attribute | Description |
| --- | --- |
| `data-empty` | Present when there is no data. |

## Accessibility

- Role: chart
- Accessible name: label
- The value is a text summary of every point, so the data is readable without the picture.
