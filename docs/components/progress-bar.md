# ProgressBar

<!-- Generated from progress-bar.doc.tsx by scripts/docs/components.mjs. Do not edit by hand. -->

Group: Status. To see it live, run `npm run showcase` and open **ProgressBar**.

Shows how far a task has come, as a cell-accurate track with its value text. Indeterminate when the amount is unknown.

## Example

```tsx
const Demo = () => <ProgressBar aria-label="Upload" value={42} locale="en-US" />;
```

### Indeterminate

```tsx
const IndeterminateExample = () => <ProgressBar aria-label="Loading" isIndeterminate />;
```

### Custom value and label

```tsx
const CustomValueAndLabel = () => (
  <ProgressBar value={3} maxValue={4} valueLabel="3 of 4">
    {({ valueText }) => (
      <div className="flex flex-col">
        <Label>Steps</Label>
        <div className="flex-row gap-1">
          <BarTrack />
          <span>{valueText}</span>
        </div>
      </div>
    )}
  </ProgressBar>
);
```

### ASCII glyphs

```tsx
const ASCIIGlyphs = () => (
  <ProgressBar aria-label="Plain" value={60} glyphs="ascii" barWidth={10} />
);
```

## Props

| Prop | Type | Default | Description |
| --- | --- | --- | --- |
| `id` | `string` |  | Element id. |
| `value` | `number` | `0` | Current value, clamped to the range. |
| `minValue` | `number` | `0` | Start of the range. |
| `maxValue` | `number` | `100` | End of the range. |
| `isIndeterminate` | `boolean` | `false` | The amount is unknown: no value is published and the track shows a marker. |
| `valueLabel` | `ReactNode` |  | Replaces the formatted value; a string is also the accessible value text. |
| `formatOptions` | `Intl.NumberFormatOptions` | `{ style: "percent" }` | How the value text is formatted. |
| `locale` | `string` |  | Locale of the value text; default is the `I18nProvider` locale. |
| `barWidth` | `number` | `20` | Cells of the default track. |
| `glyphs` | `"block" \| "ascii"` | `"block"` | Fill with eighth-cell block glyphs or with plain ASCII. |
| `aria-label` | `string` |  | Names the bar when no Label is rendered. |
| `aria-labelledby` | `string` |  | Id of the element naming the bar. |
| `aria-describedby` | `string` |  | Id of the element describing the bar. |
| `className` | `string \| (values) => string` | `"flex flex-row gap-1"` | Replaces the default utilities. |
| `style` | `CSSProperties \| (values) => CSSProperties` |  | Inline declarations. |
| `children` | `ReactNode \| (values) => ReactNode` | `track and value text` | Replaces the default layout; compose Label and BarTrack. |
| `ref` | `Ref<DirectHandle>` |  | The bar's host element. |

## Render props

| Name | Type | Description |
| --- | --- | --- |
| `percentage` | `number \| undefined` | 0 to 100; undefined while indeterminate. |
| `valueText` | `string` | The formatted value; empty while indeterminate. |
| `isIndeterminate` | `boolean` | The amount is unknown. |

## Data attributes

| Attribute | Description |
| --- | --- |
| `data-indeterminate` | Present while indeterminate. |

## Accessibility

- Role: progressbar
- Accessible name: aria-label, or a rendered Label
- The value text is aria-valuetext, else the value; an indeterminate bar publishes none.
- The host publishes the value as the node's value; min and max stay aria props.
