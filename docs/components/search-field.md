# SearchField

<!-- Generated from search-field.doc.tsx by scripts/docs/components.mjs. Do not edit by hand. -->

Group: Text input. To see it live, run `npm run showcase` and open **SearchField**.

A text field for queries: Escape clears it, Enter submits it and a Button inside it empties it.

## Example

```tsx
const Demo = () => (
  <SearchField defaultValue="kitty" onSubmit={() => undefined} className="flex flex-col">
    {({ isEmpty }) => (
      <>
        <Label>Search</Label>
        <Group>
          <Input placeholder="Find a component" />
          {isEmpty ? null : <Button>✕</Button>}
        </Group>
      </>
    )}
  </SearchField>
);
```

### Empty

```tsx
const EmptyExample = () => (
  <SearchField aria-label="Search">
    <Input placeholder="Find a component" />
  </SearchField>
);
```

### Disabled and invalid

```tsx
const DisabledAndInvalid = () => (
  <SearchField aria-label="Search" isDisabled isInvalid isReadOnly isRequired>
    <Input />
  </SearchField>
);
```

## Props

| Prop | Type | Default | Description |
| --- | --- | --- | --- |
| `value` | `string` |  | The controlled value. |
| `defaultValue` | `string` |  | The initial value when uncontrolled. |
| `onChange` | `(value: string) => void` |  | Called with the edited or cleared value. |
| `onSubmit` | `(value: string) => void` |  | Called with the value when Enter is pressed. |
| `onClear` | `() => void` |  | Called when Escape or the clear Button emptied the value. |
| `name` | `string` |  | The key of the value in the data a Form submits. |
| `isDisabled` | `boolean` | `false` | Blocks editing, clearing, focus and events. |
| `isReadOnly` | `boolean` | `false` | Keeps the value focusable but neither editable nor clearable. |
| `isRequired` | `boolean` | `false` | An empty value is invalid when native validation judges it. |
| `isInvalid` | `boolean` |  | Marks the field invalid regardless of validate. |
| `validate` | `(value: string) => string \| string[] \| true \| null \| undefined` |  | Returns the error message(s) of an invalid value. |
| `validationBehavior` | `"native" \| "aria"` | `"native" (the Form default)` | Native holds errors back until blur, Enter or submit; aria shows them as the value changes. |
| `autoFocus` | `boolean` |  | Focuses the input on mount. |
| `slot` | `string \| null` |  | Names the slot of SearchFieldContext to read. |
| `className` | `string \| (values) => string` | `"flex-col"` | Replaces the default utilities. |
| `style` | `CSSProperties \| (values) => CSSProperties` |  | Inline declarations. |
| `children` | `ReactNode \| (values) => ReactNode` |  | Label, Input, a Button that clears, description and FieldError; a function receives isEmpty. |
| `ref` | `Ref<DirectHandle>` |  | The field's root element. |

## Render props

| Name | Type | Description |
| --- | --- | --- |
| `isEmpty` | `boolean` | The value is empty. |
| `isDisabled` | `boolean` | The field is disabled. |
| `isInvalid` | `boolean` | The field shows an error. |
| `isReadOnly` | `boolean` | The field is read-only. |
| `isRequired` | `boolean` | The field is required. |

## Data attributes

| Attribute | Description |
| --- | --- |
| `data-empty` | Present while the value is empty. |
| `data-disabled` | Present while disabled. |
| `data-invalid` | Present while an error shows. |
| `data-readonly` | Present while read-only. |
| `data-required` | Present while required. |

## Keyboard

| Key | Action |
| --- | --- |
| Escape | Clears a non-empty value; on an empty one it travels on to ancestors. |
| Enter | Calls onSubmit with the value and submits the enclosing Form. |
| Press the clear Button | Clears the value and returns focus to the input. |

## Accessibility

- Role: searchbox
- Accessible name: its Label, else aria-label, else the placeholder
- States: disabled, value
- A Button inside the field clears it through ButtonContext: it is named Clear search, Tab skips it and Escape clears from the keyboard.
- Render the clear Button only while isEmpty is false; the field does not hide it.
- Invalid, read-only and required are published as aria-* props only.
