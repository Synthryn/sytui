# Meter

<!-- Generated from meter.doc.tsx by scripts/docs/components.mjs. Do not edit by hand. -->

Group: Status. To see it live, run `npm run showcase` and open **Meter**.

Shows a quantity within a known range, such as disk use or battery, as a cell-accurate track with its value text.

## Example

```tsx
const Demo = () => <Meter aria-label="Disk use" value={72} locale="en-US" />;
```

### Custom range and format

```tsx
const CustomRangeAndFormat = () => (
  <Meter
    aria-label="Temperature"
    value={21}
    minValue={-10}
    maxValue={40}
    formatOptions={{ style: "unit", unit: "celsius" }}
    locale="en-US"
  />
);
```

### ASCII glyphs

```tsx
const ASCIIGlyphs = () => <Meter aria-label="Plain" value={30} glyphs="ascii" barWidth={10} />;
```

## Props

| Prop | Type | Default | Description |
| --- | --- | --- | --- |
| `id` | `string` |  | Element id. |
| `value` | `number` | `0` | Current value, clamped to the range. |
| `minValue` | `number` | `0` | Start of the range. |
| `maxValue` | `number` | `100` | End of the range. |
| `valueLabel` | `ReactNode` |  | Replaces the formatted value; a string is also the accessible value text. |
| `formatOptions` | `Intl.NumberFormatOptions` | `{ style: "percent" }` | How the value text is formatted. |
| `locale` | `string` |  | Locale of the value text; default is the `I18nProvider` locale. |
| `barWidth` | `number` | `20` | Cells of the default track. |
| `glyphs` | `"block" \| "ascii"` | `"block"` | Fill with eighth-cell block glyphs or with plain ASCII. |
| `aria-label` | `string` |  | Names the meter when no Label is rendered. |
| `aria-labelledby` | `string` |  | Id of the element naming the meter. |
| `aria-describedby` | `string` |  | Id of the element describing the meter. |
| `className` | `string \| (values) => string` | `"flex flex-row gap-1"` | Replaces the default utilities. |
| `style` | `CSSProperties \| (values) => CSSProperties` |  | Inline declarations. |
| `children` | `ReactNode \| (values) => ReactNode` | `track and value text` | Replaces the default layout; compose Label and BarTrack. |
| `ref` | `Ref<DirectHandle>` |  | The meter's host element. |

## Render props

| Name | Type | Description |
| --- | --- | --- |
| `percentage` | `number` | 0 to 100. |
| `valueText` | `string` | The formatted value. |

## Accessibility

- Role: meter
- Accessible name: aria-label, or a rendered Label
- The value text is aria-valuetext, else the value.
- The host publishes the value as the node's value; min and max stay aria props.
