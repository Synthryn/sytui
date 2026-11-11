import { createElement } from "react";
import type { ComponentDoc } from "../shared/doc.ts";
import { Image } from "./image.ts";

// #region demo
// An 8x4 PNG, left half red and right half blue.
const PNG =
  "iVBORw0KGgoAAAANSUhEUgAAAAgAAAAECAIAAAA8r+mnAAAAFElEQVR4nGP4z8AAR0jM/wzUkwAAOn4f4QhCQp4AAAAASUVORK5CYII=";
const source = { mimeType: "image/png", data: PNG, width: 8, height: 4 } as const;

const Demo = () =>
  createElement(Image, {
    alt: "Red and blue swatch",
    bounds: { columns: 16, rows: 3 },
    source,
    cellFallback: "[red | blue]",
  });
// #endregion

export default {
  name: "Image",
  slug: "image",
  group: "Media",
  description:
    "A PNG or JPEG in a box of terminal cells: pixels on a Kitty graphics terminal, author text everywhere else.",
  Demo,
  variants: [
    {
      title: "Loading",
      Demo: () =>
        createElement(Image, {
          alt: "Avatar",
          bounds: { columns: 16, rows: 3 },
          loading: true,
        }),
    },
    {
      title: "Error",
      Demo: () =>
        createElement(Image, {
          alt: "Avatar",
          bounds: { columns: 16, rows: 3 },
          error: "404",
        }),
    },
  ],
  props: [
    { name: "id", type: "string", description: "Element id." },
    {
      name: "alt",
      type: "string",
      description: "Accessible name; the cell text without `cellFallback`.",
    },
    {
      name: "bounds",
      type: "{ columns: number; rows: number }",
      description: "The box in cells, 1 to 512 per edge; the same on both routes.",
    },
    {
      name: "source",
      type: "MediaSource",
      description:
        "PNG or JPEG as base64 with optional pixel size; validated before it is retained.",
    },
    {
      name: "fit",
      type: '"contain" | "cover" | "fill" | "none" | "scale-down"',
      default: '"contain"',
      description: "How the pixels fill the box.",
    },
    { name: "crop", type: "ImageCrop", description: "A source rectangle in pixels." },
    {
      name: "loading",
      type: "boolean",
      default: "false",
      description: "Draws no pixels and shows `loadingLabel`.",
    },
    {
      name: "error",
      type: "string",
      description: "A failure message; draws no pixels and shows `errorLabel`.",
    },
    { name: "loadingLabel", type: "string", description: "Cell text while loading." },
    { name: "errorLabel", type: "string", description: "Cell text after a failure." },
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
    { name: "ref", type: "Ref<DirectHandle>", description: "The image's host element." },
  ],
  renderProps: [
    { name: "isPending", type: "boolean", description: "`loading` is set." },
    { name: "isInvalid", type: "boolean", description: "`error` is set." },
  ],
  dataAttributes: [
    { name: "data-pending", description: "Present while loading." },
    { name: "data-invalid", description: "Present after an error." },
  ],
  keys: [],
  a11y: {
    role: "region",
    name: "alt",
    states: [],
    notes: [
      "A failure is announced assertively and loading politely.",
      "The graphics route and the cell route share the name and the box, so layout never changes with the terminal.",
    ],
  },
  source: `// An 8x4 PNG, left half red and right half blue.
const PNG =
  "iVBORw0KGgoAAAANSUhEUgAAAAgAAAAECAIAAAA8r+mnAAAAFElEQVR4nGP4z8AAR0jM/wzUkwAAOn4f4QhCQp4AAAAASUVORK5CYII=";
const source = { mimeType: "image/png", data: PNG, width: 8, height: 4 } as const;

const Demo = () =>
  createElement(Image, {
    alt: "Red and blue swatch",
    bounds: { columns: 16, rows: 3 },
    source,
    cellFallback: "[red | blue]",
  });`,
} satisfies ComponentDoc;
