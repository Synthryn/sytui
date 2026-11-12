import { createElement } from "react";
import type { ComponentDoc } from "../shared/doc.ts";
import { Image } from "./image.ts";

// #region demo
// A 128x64 PNG: a sun setting behind three ridges, 48 colours.
const PNG = [
  "iVBORw0KGgoAAAANSUhEUgAAAIAAAABACAMAAADlCI9NAAAAkFBMVEX/1nj3znW1f1SbWEGSUkGMT0GGS0F8SEJ3",
  "REJYPoxzQkJwQEJsPkNnPERkOkNhOENgOURdNkRaNURWM0RTMURQMEVMLkVJLUVGLEVDKkY4KGhBKUY+KEY7JkY5",
  "JUY2JEc0I0cxIkcvIUctIEgrH0gpH0gnHkgmHUkkHUkjHEkhHEkgG0ofG0oeG0seG0ocFjymh1JoAAAB2ElEQVR4",
  "2u2T2VqDMBCFjw0QKEYptFXrvu/2/d9Olq7JQCkdnBv/SzjM+Zkvwbcw+BFGXuBLGHwKgw9h8C4M3oTBqzB4EQbP",
  "wuBJGDwKgwdhcC8M7oTBrTC4EQbXwuBKGFwKgwthcC4MzvpkWtEUwbQ/JlmaFKTZpD6ESV+M02SoPU95nh4m6bgu",
  "hnE/ZKkJ/cESPzRpRgeR9UL+90X9UUWhkG+BTCLtg5HRqqxHQamgtBlRUYx6IDF6Xb9S0CYhsjjtgaofm1QGRBYn",
  "/JhQ2f2lgQqNG4bhJ87Pn92fG+QnMXbDOGYn1sQCqhXo2EkjZie//0R/aeCHThpDbkJ6AYsVhHYc4QFEBc7TgDoB",
  "i1MQOGnozkRrtp77DQK+MwUM9dsSgdcg4AWOQNCJiGD5rlnABlz1KwVfNQgo3xHw9yaqp3yvBrW3IBewgbcnUTNF",
  "pOEauvPAWl8qKHoF5QJcA6g9mC3ZJVEv4EAKbA2zy9tKULQRoL+cUUQRgwR2l9fUMymgczmTAg6q766wksAeVfwS",
  "eSsOLick2ooVEeyaOy9glLMlsbN8CavEejZalXNJENPRupxRYXMgWhazKdjjMO8CW31XAUuirSA1prvAoZJ/ItCC",
  "fwFxgV9ZpCmTwWNA/AAAAABJRU5ErkJggg==",
].join("");
const source = { mimeType: "image/png", data: PNG, width: 128, height: 64 } as const;

const Demo = () =>
  createElement(Image, {
    alt: "A sun setting behind three ridges",
    bounds: { columns: 48, rows: 12 },
    source,
    cellFallback: "[a sun setting behind three ridges]",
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
  source: `// A 128x64 PNG: a sun setting behind three ridges, 48 colours.
const PNG = [
  "iVBORw0KGgoAAAANSUhEUgAAAIAAAABACAMAAADlCI9NAAAAkFBMVEX/1nj3znW1f1SbWEGSUkGMT0GGS0F8SEJ3",
  "REJYPoxzQkJwQEJsPkNnPERkOkNhOENgOURdNkRaNURWM0RTMURQMEVMLkVJLUVGLEVDKkY4KGhBKUY+KEY7JkY5",
  "JUY2JEc0I0cxIkcvIUctIEgrH0gpH0gnHkgmHUkkHUkjHEkhHEkgG0ofG0oeG0seG0ocFjymh1JoAAAB2ElEQVR4",
  "2u2T2VqDMBCFjw0QKEYptFXrvu/2/d9Olq7JQCkdnBv/SzjM+Zkvwbcw+BFGXuBLGHwKgw9h8C4M3oTBqzB4EQbP",
  "wuBJGDwKgwdhcC8M7oTBrTC4EQbXwuBKGFwKgwthcC4MzvpkWtEUwbQ/JlmaFKTZpD6ESV+M02SoPU95nh4m6bgu",
  "hnE/ZKkJ/cESPzRpRgeR9UL+90X9UUWhkG+BTCLtg5HRqqxHQamgtBlRUYx6IDF6Xb9S0CYhsjjtgaofm1QGRBYn",
  "/JhQ2f2lgQqNG4bhJ87Pn92fG+QnMXbDOGYn1sQCqhXo2EkjZie//0R/aeCHThpDbkJ6AYsVhHYc4QFEBc7TgDoB",
  "i1MQOGnozkRrtp77DQK+MwUM9dsSgdcg4AWOQNCJiGD5rlnABlz1KwVfNQgo3xHw9yaqp3yvBrW3IBewgbcnUTNF",
  "pOEauvPAWl8qKHoF5QJcA6g9mC3ZJVEv4EAKbA2zy9tKULQRoL+cUUQRgwR2l9fUMymgczmTAg6q766wksAeVfwS",
  "eSsOLick2ooVEeyaOy9glLMlsbN8CavEejZalXNJENPRupxRYXMgWhazKdjjMO8CW31XAUuirSA1prvAoZJ/ItCC",
  "fwFxgV9ZpCmTwWNA/AAAAABJRU5ErkJggg==",
].join("");
const source = { mimeType: "image/png", data: PNG, width: 128, height: 64 } as const;

const Demo = () =>
  createElement(Image, {
    alt: "A sun setting behind three ridges",
    bounds: { columns: 48, rows: 12 },
    source,
    cellFallback: "[a sun setting behind three ridges]",
  });`,
} satisfies ComponentDoc;
