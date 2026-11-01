// Generated from spec/sytui/style-authoring.json.
export const STYLE_AUTHORING_DIGEST =
  "da41c33d57ccf4a611bd637b60e1366be2d93a45f8e0c1b15ce030c8534302fa";
export const STYLE_AUTHORING_REVISION = Object.freeze({ major: 0, minor: 1 });
export const STYLE_AUTHORING_LIMITS = Object.freeze({
  packetBytes: 262144,
  textBytes: 98304,
  keyBytes: 98304,
  entries: 8192,
  values: 8192,
  nesting: 32,
} as const);
export const STYLE_AUTHORING_ROOT_TAGS = Object.freeze({ node: 1, theme: 2 } as const);
export const STYLE_AUTHORING_VALUE_TAGS = Object.freeze({
  false: 1,
  true: 2,
  number: 3,
  text: 4,
  list: 5,
  record: 6,
} as const);
export const STYLE_AUTHORING_NODE_FIELDS = Object.freeze({
  recipe: "text",
  componentVariant: "record",
  classUtilities: "text",
  utilities: "text-or-text-list",
  conditions: "text-list",
  style: "record",
} as const);
export const STYLE_AUTHORING_NODE_REQUIRED = Object.freeze([] as const);
export const STYLE_AUTHORING_THEME_FIELDS = Object.freeze({
  id: "text",
  mode: "text",
  colorDepth: "text",
  tokens: "record",
  tokenAliases: "record",
  utilityAliases: "record",
  glyphs: "record",
  branches: "record",
  recipes: "record",
} as const);
export const STYLE_AUTHORING_THEME_REQUIRED = Object.freeze([
  "id",
  "mode",
  "colorDepth",
  "tokens",
  "glyphs",
] as const);
