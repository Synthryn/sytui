# Breadcrumbs

<!-- Generated from breadcrumbs.doc.tsx by scripts/docs/components.mjs. Do not edit by hand. -->

Group: Navigation. To see it live, run `npm run showcase` and open **Breadcrumbs**.

The trail of steps that leads to the current page. The last step is the current one; the links before it are Tab stops that run onAction.

## Example

```tsx
const Demo = () => (
  <Breadcrumbs aria-label="Location" onAction={() => undefined}>
    <Breadcrumb id="home">
      <Link>Home</Link>
    </Breadcrumb>
    <Breadcrumb id="docs">
      <Link>Docs</Link>
    </Breadcrumb>
    <Breadcrumb id="tabs">
      <Link>Tabs</Link>
    </Breadcrumb>
  </Breadcrumbs>
);
```

### From items with a custom separator

```tsx
const FromItemsWithACustomSeparator = () => (
  <Breadcrumbs
    aria-label="Path"
    separator=">"
    items={[
      { id: "root", label: "Root" },
      { id: "src", label: "src" },
      { id: "main", label: "main.ts" },
    ]}
  >
    {(item) => (
      <Breadcrumb id={item.id}>
        <Link>{item.label}</Link>
      </Breadcrumb>
    )}
  </Breadcrumbs>
);
```

## Props

| Prop | Type | Default | Description |
| --- | --- | --- | --- |
| `id` | `string` |  | Element id. |
| `isDisabled` | `boolean` | `false` | Disables every link of the trail. |
| `onAction` | `(key: Key) => void` |  | Called with the key of the breadcrumb whose link was pressed. |
| `separator` | `ReactNode` | `"/"` | Shown between steps. |
| `items` | `Iterable<T>` |  | The objects a function child turns into breadcrumbs. |
| `dependencies` | `readonly unknown[]` |  | Values the function child reads besides the item; a change rebuilds every step. |
| `aria-label` | `string` |  | Names the trail. |
| `aria-labelledby` | `string` |  | Id of the element naming the trail. |
| `aria-describedby` | `string` |  | Id of an element describing the trail. |
| `className` | `string \| (values) => string` |  | Replaces the default utilities. |
| `style` | `CSSProperties \| (values) => CSSProperties` |  | Inline declarations. |
| `children` | `ReactNode \| (item: T) => ReactNode` |  | Breadcrumb elements, or a function of each of `items`. |
| `ref` | `Ref<DirectHandle>` |  | The trail's host element. |

## Keyboard

| Key | Action |
| --- | --- |
| Tab | Moves to the next link of the trail (the current step has none). |
| Enter | Presses the focused link and runs onAction. |

## Accessibility

- Role: navigation
- Accessible name: aria-label or aria-labelledby
- The trail is a labelled `navigation` of `listitem` steps, each holding a `link`; the current step's link carries aria-current="page" and is disabled.
- A Link has no href: a terminal has nowhere to navigate, so onAction does the work.

## Anatomy

- `Breadcrumb`: One step of a Breadcrumbs trail, usually holding a Link. It only describes the step: its id is the key given to onAction and its children are the content.

## Breadcrumb

One step of a Breadcrumbs trail, usually holding a Link. It only describes the step: its id is the key given to onAction and its children are the content.

### Example

```tsx
const Demo = () => (
  <Breadcrumbs aria-label="Steps">
    <Breadcrumb id="cart">
      <Link>Cart</Link>
    </Breadcrumb>
    <Breadcrumb id="pay">
      <Link>Payment</Link>
    </Breadcrumb>
  </Breadcrumbs>
);
```

### Props

| Prop | Type | Default | Description |
| --- | --- | --- | --- |
| `id` | `Key` |  | The step's key, passed to onAction; unique in the trail. |
| `className` | `string \| (values) => string` |  | Replaces the default utilities. |
| `style` | `CSSProperties \| (values) => CSSProperties` |  | Inline declarations. |
| `children` | `ReactNode \| (values) => ReactNode` |  | The step's content, usually a Link. |

### Render props

| Name | Type | Description |
| --- | --- | --- |
| `isCurrent` | `boolean` | The last step: the current page. |
| `isDisabled` | `boolean` | The trail is disabled. |

### Data attributes

| Attribute | Description |
| --- | --- |
| `data-current` | The step is the last, the current one. |

### Accessibility

- Role: listitem
- Accessible name: The text of its Link
- The Link of the current step gets aria-current="page" (published as the link's `current` state) and is disabled; the step itself is never mounted by this element.
