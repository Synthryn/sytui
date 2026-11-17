# TerminalSurface

<!-- Generated from terminal-surface.doc.tsx by scripts/docs/components.mjs. Do not edit by hand. -->

Group: Media. To see it live, run `npm run showcase` and open **TerminalSurface**.

Shows a child terminal's cell frame, with its colors and attributes, as rows of text in a native custom surface.

## Example

```tsx
// `frame` is a CellFrame: the grid of styled cells a child terminal emulator produces.
const Demo = () => (
  <TerminalSurface
    frame={frame}
    label="build shell"
    className="flex-col overflow-hidden bg-[#18181b] text-[#e4e4e7]"
  />
);
```

### Loading

```tsx
const LoadingExample = () => <TerminalSurface label="build shell" columns={20} rows={2} />;
```

## Props

| Prop | Type | Default | Description |
| --- | --- | --- | --- |
| `id` | `string` |  | Element id. |
| `frame` | `CellFrame \| null` |  | The child's current frame. |
| `surface` | `CellSurface` |  | An admitted cell surface; its frame is read on every render. |
| `controller` | `TerminalSurfaceControllerLike` |  | Supplies frame, scrollback, state and viewport from its snapshot. |
| `scrollback` | `readonly string[]` |  | Plain-text rows above the frame. |
| `state` | `TerminalSurfaceState` | `"running" \| "loading"` | Lifecycle of the child; only running and exited show the frame. |
| `error` | `string` |  | Shown when the state is failed. |
| `label` | `string` | `"terminal"` | Accessible name. |
| `loadingLabel` | `string` | `"loading terminal..."` | Shown while loading. |
| `exitedLabel` | `string` | `"terminal exited"` | Shown when the child exited without a frame. |
| `errorLabel` | `string` | `"terminal unavailable"` | Shown when failed without an `error`. |
| `unsupportedLabel` | `string` | `"terminal unsupported"` | Shown when unsupported. |
| `closedLabel` | `string` | `"terminal closed"` | Shown when closed. |
| `columns` | `number` |  | Width in cells; default the frame's columns. |
| `rows` | `number` |  | Height in cells; default the frame's rows. |
| `offsetRow` | `number` | `0` | The first row of scrollback plus frame the box shows. |
| `className` | `string \| (values) => string` | `"flex-col overflow-hidden"` | Replaces the default utilities. |
| `style` | `CSSProperties \| (values) => CSSProperties` |  | Inline declarations; the box size always wins. |
| `ref` | `Ref<DirectHandle>` |  | The surface's host element. |

## Render props

| Name | Type | Description |
| --- | --- | --- |
| `isDisabled` | `boolean` | No frame is shown. |
| `state` | `TerminalSurfaceState` | Lifecycle of the child terminal. |

## Data attributes

| Attribute | Description |
| --- | --- |
| `data-state` | The lifecycle state. |
| `data-disabled` | Present while no frame is shown. |

## Accessibility

- Role: region
- Accessible name: label
- States: disabled while no frame is shown
- The value reports state, size and scrollback rows.
