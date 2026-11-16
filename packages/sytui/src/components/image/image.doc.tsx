import type { ComponentDoc } from "../shared/doc.ts";
import { Image } from "./image.ts";

// #region demo
// SUNSET_PNG is the base64 of a 96x48 PNG; any PNG or JPEG works the same way.
const Demo = () => (
  <Image
    alt="A sun setting behind three ridges"
    bounds={{ columns: 48, rows: 12 }}
    source={{ mimeType: "image/png", data: SUNSET_PNG, width: 96, height: 48 }}
    cellFallback="[a sun setting behind three ridges]"
  />
);
// #endregion

const SUNSET_PNG = [
  "iVBORw0KGgoAAAANSUhEUgAAAGAAAAAwBAMAAAAcOGL8AAAAJFBMVEUeG0sxLoFDOMptS9ioVaj/8bjgYH7yhFz5qFpb",
  "P6P80nc7KnrRMM4OAAAA6klEQVR42t2VsQ3CMBBFf++KFViBFRgBI0QPGyAmQCIDIHEwAVS0yMshJ/bFl+QSTBGhvMKx",
  "/79nlwEmwCyTfxTmmYwgLDL5R2GZyYCwyhOstbapYK9jS9Yy7BF2lWC/FsJ844l84ahxiIIV8QjCWePEgoh1geftZkCg",
  "kmvnCwW1hIIiHQIR4Sl5UM0lCFxSW0jn2RAd6KbOB2MrOlBiUBsW4l3wS/f18RF5F6qP84jBuxKhLkWtRkjKpNYjpCXX",
  "PRFE6dy7OR8MPsFl8qPw8r9HjgCYsBeFPxhwHItqb5xSoI6rIu6NVkyAD+i2/r3QwBIHAAAAAElFTkSuQmCC",
].join("");

// #region variant: Loading
const LoadingExample = () => <Image alt="Avatar" bounds={{ columns: 16, rows: 3 }} loading />;
// #endregion

// #region variant: Error
const ErrorExample = () => <Image alt="Avatar" bounds={{ columns: 16, rows: 3 }} error="404" />;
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
      Demo: LoadingExample,
      source: `const LoadingExample = () => <Image alt="Avatar" bounds={{ columns: 16, rows: 3 }} loading />;`,
    },
    {
      title: "Error",
      Demo: ErrorExample,
      source: `const ErrorExample = () => <Image alt="Avatar" bounds={{ columns: 16, rows: 3 }} error="404" />;`,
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
  source: `// SUNSET_PNG is the base64 of a 96x48 PNG; any PNG or JPEG works the same way.
const Demo = () => (
  <Image
    alt="A sun setting behind three ridges"
    bounds={{ columns: 48, rows: 12 }}
    source={{ mimeType: "image/png", data: SUNSET_PNG, width: 96, height: 48 }}
    cellFallback="[a sun setting behind three ridges]"
  />
);`,
} satisfies ComponentDoc;
