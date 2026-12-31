import type { ComponentDoc } from "../shared/doc.ts";
import { Image } from "@synthryn/sytui";
import { PHOTO_JPEG } from "./photo.ts";

// #region demo
// PHOTO_JPEG is the base64 of a 960x640 JPEG; any PNG or JPEG works the same way.
const Demo = () => (
  <Image
    alt="A lake at dusk under mountain ridges"
    bounds={{ columns: 48, rows: 16 }}
    source={{ mimeType: "image/jpeg", data: PHOTO_JPEG, width: 960, height: 640 }}
  />
);
// #endregion

// #region variant: Fit
const FitExample = () => (
  <div className="flex flex-row gap-2">
    {(["contain", "cover", "fill"] as const).map((fit) => (
      <div key={fit} className="flex flex-col">
        <span>{fit}</span>
        <Image
          alt={`Lake at dusk, ${fit}`}
          bounds={{ columns: 18, rows: 4 }}
          fit={fit}
          source={{ mimeType: "image/jpeg", data: PHOTO_JPEG, width: 960, height: 640 }}
        />
      </div>
    ))}
  </div>
);
// #endregion

// #region variant: Sizes
const SizesExample = () => (
  <div className="flex flex-row gap-2 items-start">
    <Image
      alt="Lake at dusk, small"
      bounds={{ columns: 16, rows: 5 }}
      source={{ mimeType: "image/jpeg", data: PHOTO_JPEG, width: 960, height: 640 }}
    />
    <Image
      alt="Lake at dusk, large"
      bounds={{ columns: 36, rows: 12 }}
      source={{ mimeType: "image/jpeg", data: PHOTO_JPEG, width: 960, height: 640 }}
    />
  </div>
);
// #endregion

// #region variant: Loading
const LoadingExample = () => <Image alt="Avatar" bounds={{ columns: 16, rows: 3 }} loading />;
// #endregion

// #region variant: Error
const ErrorExample = () => <Image alt="Avatar" bounds={{ columns: 16, rows: 3 }} error="404" />;
// #endregion

const doc: ComponentDoc = {
  name: "Image",
  slug: "image",
  group: "Media",
  description:
    "A PNG or JPEG in a box of terminal cells: pixels on a Kitty graphics terminal, block glyphs everywhere else.",
  Demo,
  given: {
    PHOTO_JPEG: `const PHOTO_JPEG = readFileSync("photo.jpg").toString("base64"); // a JPEG of your own`,
  },
  variants: [
    {
      title: "Fit",
      Demo: FitExample,
      source: `const FitExample = () => (
  <div className="flex flex-row gap-2">
    {(["contain", "cover", "fill"] as const).map((fit) => (
      <div key={fit} className="flex flex-col">
        <span>{fit}</span>
        <Image
          alt={\`Lake at dusk, \${fit}\`}
          bounds={{ columns: 18, rows: 4 }}
          fit={fit}
          source={{ mimeType: "image/jpeg", data: PHOTO_JPEG, width: 960, height: 640 }}
        />
      </div>
    ))}
  </div>
);`,
    },
    {
      title: "Sizes",
      Demo: SizesExample,
      source: `const SizesExample = () => (
  <div className="flex flex-row gap-2 items-start">
    <Image
      alt="Lake at dusk, small"
      bounds={{ columns: 16, rows: 5 }}
      source={{ mimeType: "image/jpeg", data: PHOTO_JPEG, width: 960, height: 640 }}
    />
    <Image
      alt="Lake at dusk, large"
      bounds={{ columns: 36, rows: 12 }}
      source={{ mimeType: "image/jpeg", data: PHOTO_JPEG, width: 960, height: 640 }}
    />
  </div>
);`,
    },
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
      description: "Accessible name; printed where the picture cannot be drawn.",
    },
    {
      name: "bounds",
      type: "{ columns: number; rows: number }",
      description: "The box in cells, 1 to 512 per edge; the same on both routes.",
    },
    {
      name: "source",
      type: "MediaSource",
      description: "PNG or JPEG as base64, with optional pixel size.",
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
      default: "a block picture",
      description: "What a terminal without graphics shows in place of the pixels.",
    },
    {
      name: "rendering",
      type: '"smooth" | "pixelated"',
      description: "pixelated scales with nearest-neighbour sampling. Default smooth.",
    },
    {
      name: "onError",
      type: "(message: string) => void",
      description: "Called when source cannot be drawn, with the reason.",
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
  source: `// PHOTO_JPEG is the base64 of a 960x640 JPEG; any PNG or JPEG works the same way.
const Demo = () => (
  <Image
    alt="A lake at dusk under mountain ridges"
    bounds={{ columns: 48, rows: 16 }}
    source={{ mimeType: "image/jpeg", data: PHOTO_JPEG, width: 960, height: 640 }}
  />
);`,
};

export default doc;
