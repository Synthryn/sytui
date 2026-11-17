# ColorSlider

<!-- Generated from color-slider.doc.tsx by scripts/docs/components.mjs. Do not edit by hand. -->

Group: Color. To see it live, run `npm run showcase` and open **ColorSlider**.

Changes one channel of a colour along a track painted with that channel's gradient, one colour per cell. Its slider is the plain Slider track and thumb with a ColorThumb that shows the colour.

## Example

```tsx
const Demo = () => (
  <ColorSlider
    channel="hue"
    defaultValue="hsl(210, 100%, 50%)"
    className="flex flex-col w-full gap-1"
  >
    <div className="flex justify-between">
      <Label>Hue</Label>
      <SliderOutput />
    </div>
    <SliderTrack>
      <ColorThumb />
    </SliderTrack>
  </ColorSlider>
);
```

### Saturation

```tsx
const SaturationExample = () => (
  <ColorSlider channel="saturation" defaultValue="hsl(210, 80%, 50%)" aria-label="Saturation">
    <SliderTrack>
      <ColorThumb />
    </SliderTrack>
  </ColorSlider>
);
```

### Alpha

```tsx
const AlphaExample = () => (
  <ColorSlider defaultValue="hsl(210, 80%, 50%)" channel="alpha" aria-label="Opacity">
    <SliderTrack>
      <ColorThumb />
    </SliderTrack>
  </ColorSlider>
);
```

### Vertical

```tsx
const VerticalExample = () => (
  <ColorSlider
    channel="saturation"
    defaultValue="hsl(210, 80%, 50%)"
    orientation="vertical"
    aria-label="Saturation"
  >
    <SliderTrack>
      <ColorThumb />
    </SliderTrack>
  </ColorSlider>
);
```

### Disabled

```tsx
const DisabledExample = () => (
  <ColorSlider
    channel="saturation"
    defaultValue="hsl(210, 80%, 50%)"
    isDisabled
    aria-label="Saturation"
  >
    <SliderTrack>
      <ColorThumb />
    </SliderTrack>
  </ColorSlider>
);
```

## Props

| Prop | Type | Default | Description |
| --- | --- | --- | --- |
| `channel` | `"hue" \| "saturation" \| "lightness" \| "brightness" \| "red" \| "green" \| "blue" \| "alpha"` |  | The channel the slider changes. |
| `colorSpace` | `"rgb" \| "hsl" \| "hsb"` | `the space of the value` | The space of the channel; the value is converted to it. A value without the channel (hue on an RGB colour) is converted to the channel's usual space. |
| `value` | `string \| Color` |  | The controlled colour. |
| `defaultValue` | `string \| Color` | `red` | The initial colour when uncontrolled. |
| `onChange` | `(color: Color) => void` |  | Called with each distinct colour while the thumb moves. |
| `onChangeEnd` | `(color: Color) => void` |  | Called once when a drag or a key press ends. |
| `orientation` | `"horizontal" \| "vertical"` | `"horizontal"` | The direction of the track; a vertical track runs from the bottom up, and a horizontal one runs from the right in a right-to-left locale. |
| `locale` | `string` | `the I18nProvider locale` | The locale that formats the value and names the colour. |
| `isDisabled` | `boolean` | `false` | Disables the slider. |
| `aria-label` | `string` | `the channel name` | Names the slider when there is no Label. |
| `aria-labelledby` | `string` |  | Id of the element naming the slider. |
| `aria-describedby` | `string` |  | Id of an element describing it. |
| `slot` | `string \| null` |  | Names the slot of ColorSliderContext to read. |
| `id` | `string` |  | Element id. |
| `className` | `string \| (values) => string` | `"flex-col w-full"` | Replaces the default utilities. |
| `style` | `CSSProperties \| (values) => CSSProperties` |  | Inline declarations. |
| `children` | `ReactNode \| (values) => ReactNode` |  | Label, SliderOutput and a SliderTrack holding a ColorThumb. |
| `ref` | `Ref<DirectHandle>` |  | The slider's host element. |

## Render props

| Name | Type | Description |
| --- | --- | --- |
| `orientation` | `"horizontal" \| "vertical"` | The track direction. |
| `isDisabled` | `boolean` | The slider is disabled. |
| `color` | `Color` | The colour the slider holds. |

## Data attributes

| Attribute | Description |
| --- | --- |
| `data-orientation` | `horizontal` or `vertical`. |
| `data-disabled` | Present while disabled. |

## Keyboard

| Key | Action |
| --- | --- |
| ArrowRight / ArrowUp | Raises the channel by one step. |
| ArrowLeft / ArrowDown | Lowers the channel by one step. |
| Shift + Arrow | Moves by a page instead of a step. |
| PageUp / PageDown | Moves the channel by a page. |
| Home / End | Moves the channel to its minimum or maximum. |

## Accessibility

- Role: slider
- Accessible name: Label, aria-label or aria-labelledby; the channel name by default
- States: disabled
- The thumb's value text is the formatted channel value and the colour's name, such as `210°, vibrant blue`.
- A horizontal slider in a right-to-left locale mirrors its keys and its gradient.
