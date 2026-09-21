import { Text } from "../controls.ts";
import type { CatalogueContract } from "./registry-types.ts";

export const MARKDOWN_CONTRACT: CatalogueContract = {
  parts: [
    "root",
    "heading",
    "link",
    "linkUrl",
    "code",
    "inlineCode",
    "codeBlock",
    "codeBlockBorder",
    "quote",
    "quoteBorder",
    "hr",
    "listBullet",
    "bold",
    "italic",
    "underline",
    "strike",
    "strikethrough",
    "paragraph",
    "list",
    "item",
    "marker",
  ],
  states: ["default", "empty", "truncated"],
  dataAttributes: ["data-part", "data-state", "data-empty", "data-truncated"],
  events: [],
  semantics: [
    "document",
    "region",
    "heading",
    "link",
    "separator",
    "list",
    "listitem",
    "grid",
    "row",
    "columnheader",
    "cell",
    "status",
  ],
  defaultRecipe: null,
  recipePrecedence: ["defaultRecipe", "className", "style", "partStyles"],
};

export const sampleText = Text({ text: "Example" });
export const inspection = Object.freeze({ legend: [], layers: [], truncated: false });
export const theme = Object.freeze({
  id: "example",
  mode: "dark" as const,
  colorDepth: "ansi16" as const,
  tokens: Object.freeze({}),
  glyphs: Object.freeze({}),
});
export const virtualSource = Object.freeze({
  count: 1,
  getKey: (): string => "one",
  getItem: (): string => "one",
});

export const layoutStates = ["default", "focused", "narrow"];
export const contentStates = ["default", "empty", "truncated"];
export const interactiveStates = ["default", "focused", "disabled"];
export const collectionStates = ["default", "selected", "empty"];
export const feedbackStates = ["default", "loading", "failure"];
