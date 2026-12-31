import type { ComponentDoc } from "../shared/doc.ts";
import { Canvas } from "@synthryn/sytui";

// #region demo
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
  <Canvas width={48} height={12} alt="A sun setting behind three ranges of hills" shapes={shapes} />
);
// #endregion

const doc: ComponentDoc = {
  name: "Canvas",
  slug: "canvas",
  group: "Media",
  description:
    "Vector shapes in a box of terminal cells: anti-aliased pixels on a Kitty graphics terminal, block glyphs everywhere else.",
  Demo,
  props: [
    { name: "id", type: "string", description: "Element id." },
    { name: "width", type: "number", description: "Width in cells, 1 to 512." },
    { name: "height", type: "number", description: "Height in cells, 1 to 512." },
    {
      name: "alt",
      type: "string",
      description: "Accessible name; printed where the shapes cannot be drawn.",
    },
    {
      name: "shapes",
      type: "readonly CanvasShape[]",
      description:
        "Paths with fill and stroke in logical pixels (16 per cell height) from the top-left corner.",
    },
    {
      name: "cellFallback",
      type: "ReactNode",
      default: "the shapes as blocks",
      description: "What a terminal without graphics shows in place of the pixels.",
    },
    {
      name: "onLayoutChange",
      type: "(event: LayoutEvent) => void",
      description:
        "The box as laid out, in cells: what shapes are placed in where the layout sizes it.",
    },
    {
      name: "fit",
      type: '"fill" | "contain"',
      description:
        "How the grid meets the box: fill (default) spans it; contain scales both axes alike and centres the drawing.",
    },
    {
      name: "className",
      type: "string | (values) => string",
      default: '"overflow-hidden"',
      description: "A string adds to the default utilities; a function replaces them.",
    },
    {
      name: "style",
      type: "CSSProperties | (values) => CSSProperties",
      description: "Inline declarations; the box size always wins.",
    },
    { name: "ref", type: "Ref<DirectHandle>", description: "The canvas' host element." },
  ],
  renderProps: [],
  dataAttributes: [],
  keys: [],
  a11y: {
    role: "region",
    name: "alt",
    states: [],
    notes: ["The shapes are not exposed; describe what they show in `alt`."],
  },
  source: `// A dusk landscape, 48 by 12 cells. Paths are in logical pixels: 8 per cell across, 16 down.
const WIDTH = 48 * 8;
const HEIGHT = 12 * 16;

const circle = (x: number, y: number, r: number) => {
  const k = r * 0.5523;
  return \`M \${x - r} \${y} C \${x - r} \${y - k} \${x - k} \${y - r} \${x} \${y - r} C \${x + k} \${y - r} \${x + r} \${y - k} \${x + r} \${y} C \${x + r} \${y + k} \${x + k} \${y + r} \${x} \${y + r} C \${x - k} \${y + r} \${x - r} \${y + k} \${x - r} \${y} Z\`;
};

/** A ridge: a sine wave filled down to the bottom edge. */
const hill = (y: number, amplitude: number, phase: number) => {
  let path = \`M 0 \${HEIGHT}\`;
  for (let x = 0; x <= WIDTH; x += 8) {
    path += \` L \${x} \${(y + amplitude * Math.sin(x / 50 + phase)).toFixed(1)}\`;
  }
  return \`\${path} L \${WIDTH} \${HEIGHT} Z\`;
};

const shapes = [
  { path: \`M 0 0 L \${WIDTH} 0 L \${WIDTH} \${HEIGHT} L 0 \${HEIGHT} Z\`, fill: "#0f172a" },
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
  <Canvas width={48} height={12} alt="A sun setting behind three ranges of hills" shapes={shapes} />
);`,
};

export default doc;
