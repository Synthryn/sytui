# ColorPicker

<!-- Generated from color-picker.doc.tsx by scripts/docs/components.mjs. Do not edit by hand. -->

Group: Color. To see it live, run `npm run showcase` and open **ColorPicker**.

Shares one colour among the colour parts below it, so a swatch, slider, area, field or swatch picker shows it and changes it without wiring. It draws nothing itself.

## Example

```tsx
const Demo = () => (
  <ColorPicker defaultValue="hsl(210, 80%, 50%)">
    <div className="flex flex-col gap-1 w-full">
      <ColorSwatch />
      <ColorSlider channel="hue">
        <SliderTrack>
          <ColorThumb />
        </SliderTrack>
      </ColorSlider>
      <ColorField>
        <Label>Hex</Label>
        <Input />
      </ColorField>
    </div>
  </ColorPicker>
);
```

### Render function

```tsx
const RenderFunction = () => (
  <ColorPicker defaultValue="#3b82f6">
    {({ color }: { color: Color }) => (
      <div className="flex flex-col gap-1">
        <ColorSwatch />
        <span>{color.toString("hex")}</span>
      </div>
    )}
  </ColorPicker>
);
```

## Props

| Prop | Type | Default | Description |
| --- | --- | --- | --- |
| `value` | `string \| Color` |  | The picked colour; without it the picker keeps its own. |
| `defaultValue` | `string \| Color` | `red` | The initial colour when uncontrolled. |
| `onChange` | `(color: Color) => void` |  | Called with the new colour whenever any part changes it. |
| `children` | `ReactNode \| ({ color }) => ReactNode` |  | The parts, or a function of the picked colour that returns them. |

## Render props

| Name | Type | Description |
| --- | --- | --- |
| `color` | `Color` | The picked colour. |

## Accessibility

- Role: none
- Accessible name: None: the parts name themselves
- It renders no element; each part keeps its own role, name and keys.
