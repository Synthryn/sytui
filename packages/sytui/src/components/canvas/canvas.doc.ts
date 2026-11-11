import { createElement } from "react";
import type { ComponentDoc } from "../shared/doc.ts";
import { Canvas } from "./canvas.ts";

// #region demo
const Demo = () =>
  createElement(Canvas, {
    width: 16,
    height: 3,
    alt: "A green rectangle",
    shapes: [{ path: "M 4 4 L 124 4 L 124 40 L 4 40 Z", fill: "#00ff00" }],
    cellFallback: "[green rectangle]",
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
  source: `const Demo = () =>
  createElement(Canvas, {
    width: 16,
    height: 3,
    alt: "A green rectangle",
    shapes: [{ path: "M 4 4 L 124 4 L 124 40 L 4 40 Z", fill: "#00ff00" }],
    cellFallback: "[green rectangle]",
  });`,
} satisfies ComponentDoc;
