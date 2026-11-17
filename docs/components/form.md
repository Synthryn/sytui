# Form

<!-- Generated from form.doc.tsx by scripts/docs/components.mjs. Do not edit by hand. -->

Group: Forms. To see it live, run `npm run showcase` and open **Form**.

Groups fields: Enter in a text field submits it, native validation blocks an invalid submit, and server errors reach the fields by name.

## Example

```tsx
const Demo = () => (
  <Form aria-label="Sign in" onSubmit={() => undefined}>
    <TextField name="user" isRequired>
      <Label>User *</Label>
      <Input />
      <FieldError />
    </TextField>
    <Button type="submit">Sign in</Button>
  </Form>
);
```

### Server errors

```tsx
const ServerErrors = () => (
  <Form aria-label="Register" validationErrors={{ user: "Name taken" }}>
    <TextField name="user" defaultValue="kitty">
      <Label>User</Label>
      <Input />
      <FieldError />
    </TextField>
  </Form>
);
```

## Props

| Prop | Type | Default | Description |
| --- | --- | --- | --- |
| `validationBehavior` | `"native" \| "aria"` | `"native"` | The default of the fields inside; native blocks a submit while a field is invalid, aria never does. |
| `validationErrors` | `Record<string, string \| string[]>` |  | Server-side errors by field name; a field shows its own until its value changes. |
| `onSubmit` | `(event: { type: 'submit', data: Record<string, string> }) => void` |  | Called with the value of every named field. |
| `onReset` | `(event: { type: 'reset' }) => void` |  | Called after every field was reset. |
| `onInvalid` | `(event: { type: 'invalid', fields }) => void` |  | Called when native validation blocked a submit, with the invalid fields. |
| `aria-label` | `string` |  | Names the form; a form publishes to accessibility only with a name. |
| `aria-labelledby` | `string` |  | Id of an element naming the form. |
| `slot` | `string \| null` |  | Names the slot of FormContext to read. |
| `id` | `string` |  | Element id. |
| `className` | `string \| (values) => string` | `"flex-col"` | Replaces the default utilities. |
| `style` | `CSSProperties \| (values) => CSSProperties` |  | Inline declarations. |
| `children` | `ReactNode \| (values) => ReactNode` |  | The fields. |
| `ref` | `Ref<DirectHandle>` |  | The form's host element. |

## Keyboard

| Key | Action |
| --- | --- |
| Enter (in a TextField or SearchField) | Submits the form; a TextArea inserts a newline instead. |

## Accessibility

- Role: form
- Accessible name: aria-label
- A submit that native validation blocked moves focus to the first invalid field, whose FieldError is announced.
- Controls outside a field submit or reset the form through FormStateContext: submit() and reset().
