# Slider

<!-- Generated from slider.doc.tsx by scripts/docs/components.mjs. Do not edit by hand. -->

Group: Number. To see it live, run `npm run showcase` and open **Slider**.

Picks a number or a range by dragging a thumb along a track or stepping it with the keys. The pointer reads the cell it is over, so the value moves in whole cells.

## Example

```tsx
const Demo = () => (
  <Slider defaultValue={40} minValue={0} maxValue={100} className="flex flex-col w-full gap-1">
    <div className="flex justify-between">
      <Label>Volume</Label>
      <SliderOutput />
    </div>
    <SliderTrack>
      <SliderThumb />
    </SliderTrack>
  </Slider>
);
```

### Range

```tsx
const RangeExample = () => (
  <Slider defaultValue={[20, 70]} aria-label="Price">
    <SliderTrack>
      <SliderThumb index={0} aria-label="Minimum" />
      <SliderThumb index={1} aria-label="Maximum" />
    </SliderTrack>
  </Slider>
);
```

### Vertical

```tsx
const VerticalExample = () => (
  <Slider defaultValue={60} orientation="vertical" aria-label="Level">
    <SliderTrack>
      <SliderThumb />
    </SliderTrack>
  </Slider>
);
```

### Disabled

```tsx
const DisabledExample = () => (
  <Slider defaultValue={30} isDisabled aria-label="Locked">
    <SliderTrack>
      <SliderThumb />
    </SliderTrack>
  </Slider>
);
```

## Props

| Prop | Type | Default | Description |
| --- | --- | --- | --- |
| `value` | `number \| number[]` |  | The controlled value or range. |
| `defaultValue` | `number \| number[]` | `minValue` | The initial value or range when uncontrolled; an array adds a thumb per entry. |
| `onChange` | `(value) => void` |  | Called with each distinct value while the thumb moves. |
| `onChangeEnd` | `(value) => void` |  | Called once when a drag or a key press ends. |
| `minValue` | `number` | `0` | The smallest value. |
| `maxValue` | `number` | `100` | The largest value. |
| `step` | `number` | `1` | The amount a key moves. |
| `orientation` | `"horizontal" \| "vertical"` | `"horizontal"` | The direction of the track; a vertical track runs from the bottom up. |
| `formatOptions` | `Intl.NumberFormatOptions` |  | Formats the value text, such as a percent. |
| `locale` | `string` | `the I18nProvider locale` | The locale that formats the value text. |
| `isDisabled` | `boolean` | `false` | Disables the slider. |
| `aria-label` | `string` |  | Names the slider when there is no Label. |
| `aria-labelledby` | `string` |  | Id of the element naming the slider. |
| `aria-describedby` | `string` |  | Id of an element describing it. |
| `slot` | `string \| null` |  | Names the slot of SliderContext to read. |
| `id` | `string` |  | Element id. |
| `className` | `string \| (values) => string` | `"flex-col w-full"` | Replaces the default utilities. |
| `style` | `CSSProperties \| (values) => CSSProperties` |  | Inline declarations. |
| `children` | `ReactNode \| (values) => ReactNode` |  | Label, SliderOutput and SliderTrack with its SliderThumbs. |
| `ref` | `Ref<DirectHandle>` |  | The slider's host element. |

## Render props

| Name | Type | Description |
| --- | --- | --- |
| `orientation` | `"horizontal" \| "vertical"` | The track direction. |
| `isDisabled` | `boolean` | The slider is disabled. |

## Data attributes

| Attribute | Description |
| --- | --- |
| `data-orientation` | `horizontal` or `vertical`. |
| `data-disabled` | Present while disabled. |

## Keyboard

| Key | Action |
| --- | --- |
| ArrowRight / ArrowUp | Moves the thumb up by one step. |
| ArrowLeft / ArrowDown | Moves the thumb down by one step. |
| Shift + Arrow | Moves the thumb by a page instead of a step. |
| PageUp / PageDown | Moves the thumb by a tenth of the range. |
| Home / End | Moves the thumb to its minimum or maximum. |

## Accessibility

- Role: slider
- Accessible name: Label, aria-label or aria-labelledby
- States: disabled, orientation
- Each thumb is a slider whose value is its formatted text and which publishes the slider's `orientation`.
- In a range, give every thumb its own aria-label.
