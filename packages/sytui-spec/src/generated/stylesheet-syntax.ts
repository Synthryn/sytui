// Generated from spec/sytui/stylesheet-syntax.json.
export const STYLESHEET_SYNTAX_DIGEST =
  "f2a804a94c5c90e101b0218c9ce4653a4579f812b2a82b05a972c17cce75c805";
export const STYLESHEET_SYNTAX_REVISION = Object.freeze({ major: 0, minor: 1 });
export const STYLESHEET_SYNTAX_LIMITS = Object.freeze({
  packetBytes: 262144,
  sourceBytes: 65536,
  textBytes: 4096,
  nodes: 8192,
  tokens: 4096,
  rules: 2048,
  selectors: 4096,
  comments: 4096,
  nesting: 32,
} as const);
export const STYLESHEET_SYNTAX_NODE_TAGS = Object.freeze({
  comment: 1,
  "style-rule": 2,
  declaration: 3,
  "at-rule": 4,
  keyframe: 5,
} as const);
export const STYLESHEET_SYNTAX_AT_RULE_TAGS = Object.freeze({
  media: 1,
  container: 2,
  supports: 3,
  layer: 4,
  theme: 5,
  utility: 6,
  keyframes: 7,
} as const);
export const STYLESHEET_SYNTAX_TOKEN_TAGS = Object.freeze({
  whitespace: 1,
  comment: 2,
  ident: 3,
  "at-keyword": 4,
  hash: 5,
  string: 6,
  number: 7,
  percentage: 8,
  dimension: 9,
  function: 10,
  url: 11,
  colon: 12,
  semicolon: 13,
  comma: 14,
  "open-paren": 15,
  "close-paren": 16,
  "open-bracket": 17,
  "close-bracket": 18,
  "open-brace": 19,
  "close-brace": 20,
  delim: 21,
} as const);
