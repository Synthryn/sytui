# FieldError

<!-- Generated from field-error.doc.tsx by scripts/docs/components.mjs. Do not edit by hand. -->

Group: Forms. To see it live, run `npm run showcase` and open **FieldError**.

The error of an invalid field, announced politely and linked to the control. It renders nothing while the field is valid.

## Example

```tsx
const Demo = () => (
  <TextField isInvalid defaultValue="ada@">
    <Label>Email</Label>
    <Input />
    <FieldError>Enter a valid email address</FieldError>
  </TextField>
);
```

## Props

| Prop | Type | Default | Description |
| --- | --- | --- | --- |
| `id` | `string` |  | Element id; a field supplies one so the control can reference the error. |
| `className` | `string \| (values) => string` | `"text-destructive"` | Replaces the default utilities. |
| `style` | `CSSProperties \| (values) => CSSProperties` |  | Inline declarations. |
| `children` | `ReactNode \| (values) => ReactNode` |  | Replaces the joined validation errors. |
| `ref` | `Ref<DirectHandle>` |  | The error's host element. |

## Render props

| Name | Type | Description |
| --- | --- | --- |
| `isInvalid` | `boolean` | Whether the field is invalid. |
| `validationErrors` | `readonly string[]` | The messages of the field. |

## Data attributes

| Attribute | Description |
| --- | --- |
| `data-invalid` | Present while the field is invalid. |

## Accessibility

- Role: status
- Accessible name: its text
- A polite live region: the message is announced when it appears.
- The control references it through aria-describedby.
