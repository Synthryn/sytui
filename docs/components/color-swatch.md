# ColorSwatch

<!-- Generated from color-swatch.doc.tsx by scripts/docs/components.mjs. Do not edit by hand. -->

Group: Color. To see it live, run `npm run showcase` and open **ColorSwatch**.

A block filled with one colour, named for a screen reader by the colour's own name. It is two cells wide and one tall; the colour is shown opaque, whatever its alpha.

## Example

```tsx
const Demo = () => (
  <div className="flex flex-row gap-1">
    <ColorSwatch color="#e5484d" />
    <ColorSwatch color="hsl(142, 71%, 45%)" />
    <ColorSwatch color="rgb(59, 130, 246)" />
  </div>
);
```

### Large

```tsx
const LargeExample = () => <ColorSwatch color="#8b5cf6" className="w-[64px] h-[32px]" />;
```

### Named

```tsx
const NamedExample = () => <ColorSwatch color="#f59e0b" aria-label="Accent" />;
```

## Props

| Prop | Type | Default | Description |
| --- | --- | --- | --- |
| `color` | `string \| Color` |  | The colour to show, as a string (`#rrggbb`, `hsl(...)`, `rgb(...)`) or a parsed Color; inside a ColorPicker it is the picked colour. |
| `locale` | `string` | `the I18nProvider locale` | The locale that names the colour. |
| `aria-label` | `string` |  | Prefixes the colour name in the accessible name. |
| `slot` | `string \| null` |  | Names the slot of ColorSwatchContext to read. |
| `id` | `string` |  | Element id. |
| `className` | `string \| (values) => string` | `"w-[16px] h-[16px] flex items-center justify-center"` | Replaces the default utilities. |
| `style` | `CSSProperties \| (values) => CSSProperties` |  | Inline declarations; a background replaces the colour. |
| `children` | `ReactNode \| (values) => ReactNode` |  | Text drawn on the colour, in black or white whichever reads. |
| `ref` | `Ref<DirectHandle>` |  | The swatch's host element. |

## Render props

| Name | Type | Description |
| --- | --- | --- |
| `color` | `Color` | The colour shown. |
| `colorName` | `string` | The localized name, such as `vibrant red`. |

## Accessibility

- Role: img
- Accessible name: The colour name, after an aria-label when there is one
- aria-roledescription is "color swatch".
