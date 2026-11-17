# ColorArea

<!-- Generated from color-area.doc.tsx by scripts/docs/components.mjs. Do not edit by hand. -->

Group: Color. To see it live, run `npm run showcase` and open **ColorArea**.

Changes two channels of a colour at once on a plane painted with their gradient (smooth on Kitty graphics, one colour per cell otherwise). A press picks the colour under the pointer and the thumb follows the pointer until release.

## Example

```tsx
const Demo = () => (
  <ColorArea
    defaultValue="hsb(210, 70%, 80%)"
    colorSpace="hsb"
    xChannel="saturation"
    yChannel="brightness"
  >
    <ColorThumb />
  </ColorArea>
);
```

### Red and green

```tsx
const RedAndGreen = () => (
  <ColorArea defaultValue="#336699" xChannel="red" yChannel="green">
    <ColorThumb />
  </ColorArea>
);
```

### Disabled

```tsx
const DisabledExample = () => (
  <ColorArea defaultValue="#336699" isDisabled>
    <ColorThumb />
  </ColorArea>
);
```

## Props

| Prop | Type | Default | Description |
| --- | --- | --- | --- |
| `value` | `string \| Color` |  | The controlled colour. |
| `defaultValue` | `string \| Color` | `#ffffff` | The initial colour when uncontrolled. |
| `colorSpace` | `"rgb" \| "hsl" \| "hsb"` | `the space of the value` | The space of the two channels; the value is converted to it. |
| `xChannel` | `ColorChannel` |  | The channel on the horizontal axis; by default the first of the space. |
| `yChannel` | `ColorChannel` |  | The channel on the vertical axis, rising upward; by default the second. |
| `onChange` | `(color: Color) => void` |  | Called with each distinct colour while the thumb moves. |
| `onChangeEnd` | `(color: Color) => void` |  | Called once when a drag or a key press ends. |
| `isDisabled` | `boolean` | `false` | Disables the area. |
| `locale` | `string` | `the I18nProvider locale` | The locale that formats the channel values and names the colour. |
| `aria-label` | `string` | `the two channel names` | Names the area and its thumb. |
| `aria-labelledby` | `string` |  | Id of the element naming the area. |
| `aria-describedby` | `string` |  | Id of an element describing it. |
| `slot` | `string \| null` |  | Names the slot of ColorAreaContext to read. |
| `id` | `string` |  | Element id. |
| `className` | `string \| (values) => string` | `"relative flex-col w-full max-w-[256px] h-[192px]"` | Replaces the default utilities; the height should stay twelve rows, one per gradient. |
| `style` | `CSSProperties \| (values) => CSSProperties` |  | Inline declarations. |
| `children` | `ReactNode \| (values) => ReactNode` |  | A ColorThumb. |
| `ref` | `Ref<DirectHandle>` |  | The area's host element. |

## Render props

| Name | Type | Description |
| --- | --- | --- |
| `isHovered` | `boolean` | The pointer is over the area. |
| `isDisabled` | `boolean` | The area is disabled. |
| `isDragging` | `boolean` | A press is moving the thumb. |
| `color` | `Color` | The colour the area holds. |

## Data attributes

| Attribute | Description |
| --- | --- |
| `data-hovered` | Present while the pointer is over the area. |
| `data-disabled` | Present while disabled. |
| `data-dragging` | Present while a press is moving the thumb. |

## Keyboard

| Key | Action |
| --- | --- |
| ArrowRight / ArrowLeft | Raises or lowers the horizontal channel by a step. |
| ArrowUp / ArrowDown | Raises or lowers the vertical channel by a step. |
| Shift + Arrow | Moves by a page instead of a step. |
| PageUp / PageDown | Raises or lowers the vertical channel by a page. |
| Home / End | Lowers or raises the horizontal channel by a page. |

## Accessibility

- Role: slider
- Accessible name: aria-label or the two channel names
- States: disabled
- The thumb is one two-dimensional slider (aria-roledescription `2D slider`); its value text names both channels and the colour.
- In a right-to-left locale the horizontal axis is mirrored: its maximum is on the left, and ArrowLeft raises it.
