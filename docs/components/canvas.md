# Canvas

<!-- Generated from canvas.doc.tsx by scripts/docs/components.mjs. Do not edit by hand. -->

Group: Media. To see it live, run `npm run showcase` and open **Canvas**.

Vector shapes in a box of terminal cells: anti-aliased pixels on a Kitty graphics terminal, author text everywhere else.

## Example

```tsx
// A dusk landscape, 48 by 12 cells. Paths are in logical pixels: 8 per cell across, 16 down.
const WIDTH = 48 * 8;
const HEIGHT = 12 * 16;

const circle = (x: number, y: number, r: number) => {
  const k = r * 0.5523;
  return `M ${x - r} ${y} C ${x - r} ${y - k} ${x - k} ${y - r} ${x} ${y - r} C ${x + k} ${y - r} ${x + r} ${y - k} ${x + r} ${y} C ${x + r} ${y + k} ${x + k} ${y + r} ${x} ${y + r} C ${x - k} ${y + r} ${x - r} ${y + k} ${x - r} ${y} Z`;
};

/** A ridge: a sine wave filled down to the bottom edge. */
const hill = (y: number, amplitude: number, phase: number) => {
  let path = `M 0 ${HEIGHT}`;
  for (let x = 0; x <= WIDTH; x += 8) {
    path += ` L ${x} ${(y + amplitude * Math.sin(x / 50 + phase)).toFixed(1)}`;
  }
  return `${path} L ${WIDTH} ${HEIGHT} Z`;
};

const shapes = [
  { path: `M 0 0 L ${WIDTH} 0 L ${WIDTH} ${HEIGHT} L 0 ${HEIGHT} Z`, fill: "#0f172a" },
  { path: circle(286, 74, 52), fill: "#f59e0b33" },
  { path: circle(286, 74, 34), fill: "#fbbf24" },
  { path: hill(120, 16, 0), fill: "#4f46e5" },
  { path: hill(150, 12, 2), fill: "#3730a3" },
  { path: hill(176, 6, 4), fill: "#1e1b4b" },
  { path: "M 24 40 C 60 22 96 22 132 40", stroke: "#a5b4fc", strokeWidth: 3, cap: "round" },
  { path: circle(60, 60, 3), fill: "#e0e7ff" },
  { path: circle(150, 30, 2), fill: "#e0e7ff" },
  { path: circle(210, 56, 2.5), fill: "#e0e7ff" },
] as const;

const Demo = () => (
  <Canvas
    width={48}
    height={12}
    alt="A sun setting behind three ranges of hills"
    shapes={shapes}
    cellFallback="[a sun setting behind three ranges of hills]"
  />
);
```

## Props

| Prop | Type | Default | Description |
| --- | --- | --- | --- |
| `id` | `string` |  | Element id. |
| `width` | `number` |  | Width in cells, 1 to 512. |
| `height` | `number` |  | Height in cells, 1 to 512. |
| `alt` | `string` |  | Accessible name; the cell text without `cellFallback`. |
| `shapes` | `readonly CanvasShape[]` |  | Paths with fill and stroke in logical pixels (16 per cell height) from the top-left corner. |
| `cellFallback` | `ReactNode` | `alt` | What the cell route shows in place of the pixels. |
| `className` | `string \| (values) => string` | `"overflow-hidden"` | Replaces the default utilities. |
| `style` | `CSSProperties \| (values) => CSSProperties` |  | Inline declarations; the box size always wins. |
| `ref` | `Ref<DirectHandle>` |  | The canvas' host element. |

## Accessibility

- Role: region
- Accessible name: alt
- The shapes are not exposed; describe what they show in `alt`.
