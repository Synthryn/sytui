import { createElement } from "react";
import type { ComponentDoc } from "../shared/doc.ts";
import { Canvas } from "./canvas.ts";

// #region demo
// A dusk landscape, 48 by 12 cells: flat fills, cubic curves, a translucent glow and a stroke.
// Paths are in logical pixels: 8 per cell across, 16 per cell down.
const shapes = [
  { path: "M 0 0 L 384 0 L 384 192 L 0 192 Z", fill: "#0f172a" },
  {
    path: "M 234 74 C 234 45.3 257.3 22 286 22 C 314.7 22 338 45.3 338 74 C 338 102.7 314.7 126 286 126 C 257.3 126 234 102.7 234 74 Z",
    fill: "#f59e0b33",
  },
  {
    path: "M 252 74 C 252 55.2 267.2 40 286 40 C 304.8 40 320 55.2 320 74 C 320 92.8 304.8 108 286 108 C 267.2 108 252 92.8 252 74 Z",
    fill: "#fbbf24",
  },
  {
    path: "M 0 132 C 60 92 120 100 184 126 C 244 150 304 96 384 120 L 384 192 L 0 192 Z",
    fill: "#4f46e5",
  },
  {
    path: "M 0 158 C 84 122 150 168 232 150 C 292 136 340 152 384 142 L 384 192 L 0 192 Z",
    fill: "#3730a3",
  },
  {
    path: "M 0 180 C 70 164 150 186 230 174 C 300 164 350 178 384 172 L 384 192 L 0 192 Z",
    fill: "#1e1b4b",
  },
  {
    path: "M 24 40 C 60 22 96 22 132 40",
    stroke: "#a5b4fc",
    strokeWidth: 3,
    cap: "round",
  },
  {
    path: "M 57 60 C 57 58.3 58.3 57 60 57 C 61.7 57 63 58.3 63 60 C 63 61.7 61.7 63 60 63 C 58.3 63 57 61.7 57 60 Z",
    fill: "#e0e7ff",
  },
  {
    path: "M 148 30 C 148 28.9 148.9 28 150 28 C 151.1 28 152 28.9 152 30 C 152 31.1 151.1 32 150 32 C 148.9 32 148 31.1 148 30 Z",
    fill: "#e0e7ff",
  },
  {
    path: "M 207.5 56 C 207.5 54.6 208.6 53.5 210 53.5 C 211.4 53.5 212.5 54.6 212.5 56 C 212.5 57.4 211.4 58.5 210 58.5 C 208.6 58.5 207.5 57.4 207.5 56 Z",
    fill: "#e0e7ff",
  },
] as const;

const Demo = () =>
  createElement(Canvas, {
    width: 48,
    height: 12,
    alt: "A sun setting behind three ranges of hills",
    shapes,
    cellFallback: "[a sun setting behind three ranges of hills]",
  });
// #endregion

export default {
  name: "Canvas",
  slug: "canvas",
  group: "Media",
  description:
    "Vector shapes in a box of terminal cells: anti-aliased pixels on a Kitty graphics terminal, author text everywhere else.",
  Demo,
  props: [
    { name: "id", type: "string", description: "Element id." },
    { name: "width", type: "number", description: "Width in cells, 1 to 512." },
    { name: "height", type: "number", description: "Height in cells, 1 to 512." },
    {
      name: "alt",
      type: "string",
      description: "Accessible name; the cell text without `cellFallback`.",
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
      default: "alt",
      description: "What the cell route shows in place of the pixels.",
    },
    {
      name: "className",
      type: "string | (values) => string",
      default: '"overflow-hidden"',
      description: "Replaces the default utilities.",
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
  source: `// A dusk landscape, 48 by 12 cells: flat fills, cubic curves, a translucent glow and a stroke.
// Paths are in logical pixels: 8 per cell across, 16 per cell down.
const shapes = [
  { path: "M 0 0 L 384 0 L 384 192 L 0 192 Z", fill: "#0f172a" },
  {
    path: "M 234 74 C 234 45.3 257.3 22 286 22 C 314.7 22 338 45.3 338 74 C 338 102.7 314.7 126 286 126 C 257.3 126 234 102.7 234 74 Z",
    fill: "#f59e0b33",
  },
  {
    path: "M 252 74 C 252 55.2 267.2 40 286 40 C 304.8 40 320 55.2 320 74 C 320 92.8 304.8 108 286 108 C 267.2 108 252 92.8 252 74 Z",
    fill: "#fbbf24",
  },
  {
    path: "M 0 132 C 60 92 120 100 184 126 C 244 150 304 96 384 120 L 384 192 L 0 192 Z",
    fill: "#4f46e5",
  },
  {
    path: "M 0 158 C 84 122 150 168 232 150 C 292 136 340 152 384 142 L 384 192 L 0 192 Z",
    fill: "#3730a3",
  },
  {
    path: "M 0 180 C 70 164 150 186 230 174 C 300 164 350 178 384 172 L 384 192 L 0 192 Z",
    fill: "#1e1b4b",
  },
  {
    path: "M 24 40 C 60 22 96 22 132 40",
    stroke: "#a5b4fc",
    strokeWidth: 3,
    cap: "round",
  },
  {
    path: "M 57 60 C 57 58.3 58.3 57 60 57 C 61.7 57 63 58.3 63 60 C 63 61.7 61.7 63 60 63 C 58.3 63 57 61.7 57 60 Z",
    fill: "#e0e7ff",
  },
  {
    path: "M 148 30 C 148 28.9 148.9 28 150 28 C 151.1 28 152 28.9 152 30 C 152 31.1 151.1 32 150 32 C 148.9 32 148 31.1 148 30 Z",
    fill: "#e0e7ff",
  },
  {
    path: "M 207.5 56 C 207.5 54.6 208.6 53.5 210 53.5 C 211.4 53.5 212.5 54.6 212.5 56 C 212.5 57.4 211.4 58.5 210 58.5 C 208.6 58.5 207.5 57.4 207.5 56 Z",
    fill: "#e0e7ff",
  },
] as const;

const Demo = () =>
  createElement(Canvas, {
    width: 48,
    height: 12,
    alt: "A sun setting behind three ranges of hills",
    shapes,
    cellFallback: "[a sun setting behind three ranges of hills]",
  });`,
} satisfies ComponentDoc;
