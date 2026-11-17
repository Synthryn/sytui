# ColorField

<!-- Generated from color-field.doc.tsx by scripts/docs/components.mjs. Do not edit by hand. -->

Group: Color. To see it live, run `npm run showcase` and open **ColorField**.

A text field for a colour: a hex field by default, or a number field for one channel with `channel`. The text commits on blur or Enter.

## Example

```tsx
const Demo = () => (
  <ColorField defaultValue="#e5484d" isRequired>
    <Label>Accent</Label>
    <Input />
    <Text slot="description">A hex colour</Text>
    <FieldError />
  </ColorField>
);
```

### Hue channel

```tsx
const HueChannel = () => (
  <ColorField aria-label="Accent" channel="hue" defaultValue="hsl(210, 80%, 50%)">
    <Input />
  </ColorField>
);
```

### Empty

```tsx
const EmptyExample = () => (
  <ColorField aria-label="Accent" defaultValue={null}>
    <Input />
  </ColorField>
);
```

### Invalid

```tsx
const InvalidExample = () => (
  <ColorField defaultValue="#e5484d" aria-label="Accent" isInvalid>
    <Input />
  </ColorField>
);
```

### Read only

```tsx
const ReadOnly = () => (
  <ColorField defaultValue="#e5484d" aria-label="Accent" isReadOnly>
    <Input />
  </ColorField>
);
```

### Disabled

```tsx
const DisabledExample = () => (
  <ColorField defaultValue="#e5484d" aria-label="Accent" isDisabled>
    <Input />
  </ColorField>
);
```

## Props

| Prop | Type | Default | Description |
| --- | --- | --- | --- |
| `value` | `string \| Color \| null` |  | The controlled colour; `null` is an empty field. |
| `defaultValue` | `string \| Color \| null` |  | The initial colour when uncontrolled. |
| `onChange` | `(color: Color \| null) => void` |  | Called with the committed colour, `null` when the field is emptied. |
| `channel` | `ColorChannel` |  | Edits one channel as a number; without it the field edits a hex colour. |
| `colorSpace` | `"rgb" \| "hsl" \| "hsb"` | `RGB for red, green and blue; HSB for brightness; HSL otherwise` | The space of `channel`. |
| `locale` | `string` | `the I18nProvider locale` | The locale that parses and formats a channel and names it. |
| `isDisabled` | `boolean` | `false` | Disables the field. |
| `isReadOnly` | `boolean` | `false` | Keeps the text selectable but not editable. |
| `isRequired` | `boolean` | `false` | Marks the field as required. |
| `isInvalid` | `boolean` |  | Marks the field invalid; it takes over from `validate`. |
| `validate` | `(color: Color \| null) => string \| string[] \| true \| null \| undefined` |  | Returns an error message (or several) for a colour that should be invalid. |
| `autoFocus` | `boolean` | `false` | Focuses the input on mount. |
| `aria-label` | `string` |  | Names the field when there is no Label. |
| `aria-labelledby` | `string` |  | Id of the element naming the field. |
| `aria-describedby` | `string` |  | Id of an element describing it. |
| `slot` | `string \| null` |  | Names the slot of ColorFieldContext to read. |
| `id` | `string` |  | Element id. |
| `className` | `string \| (values) => string` | `"flex-col w-full"` | Replaces the default utilities. |
| `style` | `CSSProperties \| (values) => CSSProperties` |  | Inline declarations. |
| `children` | `ReactNode \| (values) => ReactNode` |  | Label, Input, a Text slot=description and FieldError. |
| `ref` | `Ref<DirectHandle>` |  | The field's root element. |

## Render props

| Name | Type | Description |
| --- | --- | --- |
| `isFocusWithin` | `boolean` | A part of the field holds focus. |
| `isDisabled` | `boolean` | The field is disabled. |
| `isInvalid` | `boolean` | The field is invalid. |
| `isReadOnly` | `boolean` | The field is read only. |
| `isRequired` | `boolean` | The field is required. |
| `isEmpty` | `boolean` | The input has no text. |

## Data attributes

| Attribute | Description |
| --- | --- |
| `data-focus-within` | Present while a part of the field holds focus. |
| `data-disabled` | Present while disabled. |
| `data-invalid` | Present while invalid. |
| `data-readonly` | Present while read only. |
| `data-required` | Present while required. |
| `data-empty` | Present while the input has no text. |

## Keyboard

| Key | Action |
| --- | --- |
| ArrowUp / ArrowDown | Raises or lowers the colour or channel by one step. |
| Shift + Arrow | Moves a channel by a page instead of a step. |
| PageUp / PageDown | Moves a channel by a page. |
| Home / End | Jumps a channel to its minimum or maximum. |
| Enter | Commits the typed text. |

## Accessibility

- Role: textbox
- Accessible name: Label, aria-label or aria-labelledby; with `channel`, a spinbutton named by the channel
- States: disabled, invalid, readonly, required
- A hex field accepts partial entries and commits a whole colour on blur or Enter.
- With `channel` the input is a spinbutton and its text is parsed and formatted by locale.
