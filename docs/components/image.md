# Image

<!-- Generated from image.doc.tsx by scripts/docs/components.mjs. Do not edit by hand. -->

Group: Media. To see it live, run `npm run showcase` and open **Image**.

A PNG or JPEG in a box of terminal cells: pixels on a Kitty graphics terminal, author text everywhere else.

## Example

```tsx
// SUNSET_PNG is the base64 of a 96x48 PNG; any PNG or JPEG works the same way.
const Demo = () => (
  <Image
    alt="A sun setting behind three ridges"
    bounds={{ columns: 48, rows: 12 }}
    source={{ mimeType: "image/png", data: SUNSET_PNG, width: 96, height: 48 }}
    cellFallback="[a sun setting behind three ridges]"
  />
);
```

### Loading

```tsx
const LoadingExample = () => <Image alt="Avatar" bounds={{ columns: 16, rows: 3 }} loading />;
```

### Error

```tsx
const ErrorExample = () => <Image alt="Avatar" bounds={{ columns: 16, rows: 3 }} error="404" />;
```

## Props

| Prop | Type | Default | Description |
| --- | --- | --- | --- |
| `id` | `string` |  | Element id. |
| `alt` | `string` |  | Accessible name; the cell text without `cellFallback`. |
| `bounds` | `{ columns: number; rows: number }` |  | The box in cells, 1 to 512 per edge; the same on both routes. |
| `source` | `MediaSource` |  | PNG or JPEG as base64 with optional pixel size; validated before it is retained. |
| `fit` | `"contain" \| "cover" \| "fill" \| "none" \| "scale-down"` | `"contain"` | How the pixels fill the box. |
| `crop` | `ImageCrop` |  | A source rectangle in pixels. |
| `loading` | `boolean` | `false` | Draws no pixels and shows `loadingLabel`. |
| `error` | `string` |  | A failure message; draws no pixels and shows `errorLabel`. |
| `loadingLabel` | `string` |  | Cell text while loading. |
| `errorLabel` | `string` |  | Cell text after a failure. |
| `cellFallback` | `ReactNode` | `alt` | What the cell route shows in place of the pixels. |
| `className` | `string \| (values) => string` | `"overflow-hidden"` | Replaces the default utilities. |
| `style` | `CSSProperties \| (values) => CSSProperties` |  | Inline declarations; the box size always wins. |
| `ref` | `Ref<DirectHandle>` |  | The image's host element. |

## Render props

| Name | Type | Description |
| --- | --- | --- |
| `isPending` | `boolean` | `loading` is set. |
| `isInvalid` | `boolean` | `error` is set. |

## Data attributes

| Attribute | Description |
| --- | --- |
| `data-pending` | Present while loading. |
| `data-invalid` | Present after an error. |

## Accessibility

- Role: region
- Accessible name: alt
- A failure is announced assertively and loading politely.
- The graphics route and the cell route share the name and the box, so layout never changes with the terminal.
