import { unreachable } from "../runtime/unreachable.ts";

/**
 * What the engine makes of a declaration: the properties it sets, and whether it takes the value.
 * A refused declaration leaves the one below it in force, so a class is only named for a value that
 * is known to be taken.
 */

type Kind =
  | { readonly type: "length"; readonly words: readonly string[] }
  | { readonly type: "words"; readonly words: readonly string[] }
  | { readonly type: "color" }
  | { readonly type: "number" }
  /** Values with a grammar of their own: what Tailwind itself writes is taken. */
  | { readonly type: "composed" };

const SIDES = ["top", "right", "bottom", "left"] as const;
/** The sides a word names in a left-to-right box; `block` and `inline` name two. */
const SIDE_WORDS: Readonly<Record<string, readonly (typeof SIDES)[number][]>> = {
  "": SIDES,
  top: ["top"],
  right: ["right"],
  bottom: ["bottom"],
  left: ["left"],
  "block-start": ["top"],
  "block-end": ["bottom"],
  "inline-start": ["left"],
  "inline-end": ["right"],
  inline: ["left", "right"],
  block: ["top", "bottom"],
};

const words = (...list: readonly string[]): Kind => ({ type: "words", words: list });
const length = (...list: readonly string[]): Kind => ({ type: "length", words: list });
const COLOR: Kind = { type: "color" };
const NUMBER: Kind = { type: "number" };
const COMPOSED: Kind = { type: "composed" };
const SIZES = ["auto", "min-content", "max-content", "fit-content"];
const LINES = words("none", "hidden", "solid", "dashed", "dotted", "double");
const OVERFLOW = words("visible", "hidden", "clip", "scroll", "auto");
const PLACES = ["flex-start", "flex-end", "start", "end", "center", "stretch", "normal"];
const SPACED = [...PLACES, "space-between", "space-around", "space-evenly"];
const BOUNCE = words("auto", "contain", "none");

/** `name`, `name-top`, `name-inline`, ... of a box; `suffix` is the end of a border's names. */
function box(name: string, suffix: string, kind: Kind, out = name): [string, Lowered][] {
  return Object.entries(SIDE_WORDS).map(([word, sides]) => [
    [name, word, suffix].filter((part) => part !== "").join("-"),
    {
      keys: sides.map((side) => [out, side, suffix].filter((part) => part !== "").join("-")),
      kind,
    },
  ]);
}

interface Lowered {
  /** The properties it sets, spelled out. */
  readonly keys: readonly string[];
  readonly kind: Kind;
}

/** Properties that stand for themselves. */
const PLAIN: Readonly<Record<string, Kind>> = {
  display: words(
    "block",
    "flex",
    "grid",
    "none",
    "inline",
    "inline-block",
    "inline-flex",
    "inline-grid",
    "flow-root",
    "-webkit-box",
  ),
  "box-sizing": words("border-box", "content-box"),
  "flex-direction": words("row", "row-reverse", "column", "column-reverse"),
  "flex-wrap": words("nowrap", "wrap", "wrap-reverse"),
  "flex-grow": NUMBER,
  "flex-shrink": NUMBER,
  "flex-basis": length(...SIZES),
  order: NUMBER,
  "justify-content": words(...SPACED, "left", "right"),
  "align-items": words(...PLACES, "self-start", "self-end", "baseline"),
  "align-self": words(...PLACES, "self-start", "self-end", "baseline", "auto"),
  "align-content": words(...SPACED),
  "justify-items": words(...PLACES, "self-start", "self-end", "left", "right"),
  "justify-self": words(...PLACES, "self-start", "self-end", "left", "right", "auto"),
  "grid-template-columns": COMPOSED,
  "grid-template-rows": COMPOSED,
  "grid-template-areas": COMPOSED,
  "grid-auto-columns": COMPOSED,
  "grid-auto-rows": COMPOSED,
  "grid-auto-flow": COMPOSED,
  "grid-column-start": COMPOSED,
  "grid-column-end": COMPOSED,
  "grid-row-start": COMPOSED,
  "grid-row-end": COMPOSED,
  "aspect-ratio": COMPOSED,
  position: words("static", "relative", "absolute", "fixed", "sticky"),
  "z-index": { type: "length", words: ["auto"] },
  "overflow-x": OVERFLOW,
  "overflow-y": OVERFLOW,
  "overscroll-behavior-x": BOUNCE,
  "overscroll-behavior-y": BOUNCE,
  "overflow-anchor": words("auto", "none"),
  "scroll-snap-type": COMPOSED,
  "scroll-snap-align": COMPOSED,
  cursor: COMPOSED,
  "pointer-events": words("auto", "none"),
  "glyph-profile": words("unicode", "ascii"),
  visibility: words("visible", "hidden"),
  "text-overflow": words("clip", "ellipsis"),
  "font-family": COMPOSED,
  "font-size": length(),
  "font-variant-numeric": words("normal", "tabular-nums"),
  "font-weight": NUMBER,
  "font-style": words("normal", "italic", "oblique"),
  "text-intensity": words("normal", "dim"),
  "text-inverse": words("normal", "inverse"),
  "line-height": COMPOSED,
  "letter-spacing": length("normal"),
  "text-align": words("start", "left", "center", "end", "right"),
  direction: words("ltr", "rtl"),
  "text-decoration-line": words("none", "underline", "line-through", "overline"),
  "text-decoration-style": words("solid", "double", "dotted", "dashed", "wavy"),
  "text-transform": words("none", "uppercase", "lowercase", "capitalize"),
  "text-wrap": words("wrap", "nowrap", "balance", "pretty"),
  "white-space": words("normal", "nowrap", "pre", "pre-wrap", "pre-line", "break-spaces"),
  "overflow-wrap": words("normal", "break-word", "anywhere"),
  "word-break": words("normal", "break-all", "keep-all"),
  color: COLOR,
  "background-color": COLOR,
  "background-image": COMPOSED,
  "background-clip": words("text", "border-box", "padding-box", "content-box"),
  fill: COLOR,
  "accent-color": COLOR,
  "caret-color": COLOR,
  "caret-shape": words("auto", "bar", "block", "underscore"),
  "outline-color": COLOR,
  "outline-style": LINES,
  "outline-width": length(),
  "outline-offset": length(),
  "box-shadow": COMPOSED,
  "text-shadow": COMPOSED,
  opacity: NUMBER,
  "container-type": words("normal", "inline-size", "size"),
  "container-name": COMPOSED,
  "transition-property": COMPOSED,
  "transition-duration": COMPOSED,
  "transition-delay": COMPOSED,
  "transition-timing-function": COMPOSED,
  "animation-delay": COMPOSED,
  translate: COMPOSED,
  scale: COMPOSED,
  // Parts of a filter can be refused and the rest taken.
  filter: { type: "words", words: ["none"] },
  isolation: words("auto", "isolate"),
};

const SIZE_NAMES = [
  ["width", "inline-size", length(...SIZES)],
  ["height", "block-size", length(...SIZES)],
  ["min-width", "min-inline-size", length(...SIZES)],
  ["min-height", "min-block-size", length(...SIZES)],
  ["max-width", "max-inline-size", length("none", ...SIZES.slice(1))],
  ["max-height", "max-block-size", length("none", ...SIZES.slice(1))],
] as const;

const CORNERS = [
  ["top-left", "start-start"],
  ["top-right", "start-end"],
  ["bottom-right", "end-end"],
  ["bottom-left", "end-start"],
] as const;
const ROUND = length();

/** Names that set several properties, or the same as another name. */
const SHARED: readonly (readonly [name: string, keys: readonly string[], kind?: Kind])[] = [
  ["flex", ["flex-grow", "flex-shrink", "flex-basis"], COMPOSED],
  ["place-content", ["align-content", "justify-content"]],
  ["place-items", ["align-items", "justify-items"]],
  ["place-self", ["align-self", "justify-self"]],
  ["gap", ["row-gap", "column-gap"], length("normal")],
  ["grid-gap", ["row-gap", "column-gap"], length("normal")],
  ["row-gap", ["row-gap"], length("normal")],
  ["grid-row-gap", ["row-gap"], length("normal")],
  ["column-gap", ["column-gap"], length("normal")],
  ["grid-column-gap", ["column-gap"], length("normal")],
  ["grid-template", ["grid-template-rows", "grid-template-columns", "grid-template-areas"]],
  ["grid-area", ["grid-row-start", "grid-column-start", "grid-row-end", "grid-column-end"]],
  ["grid-column", ["grid-column-start", "grid-column-end"]],
  ["grid-row", ["grid-row-start", "grid-row-end"]],
  ["overflow", ["overflow-x", "overflow-y"]],
  ["overscroll-behavior", ["overscroll-behavior-x", "overscroll-behavior-y"]],
  ["overscroll-behavior-inline", ["overscroll-behavior-x"]],
  ["overscroll-behavior-block", ["overscroll-behavior-y"]],
  ["-webkit-line-clamp", ["line-clamp"], length("none")],
  ["line-clamp", ["line-clamp"], length("none")],
  ["text-decoration", ["text-decoration-line", "text-decoration-style"]],
  ["word-wrap", ["overflow-wrap"]],
  ["-webkit-background-clip", ["background-clip"]],
  [
    "transition",
    [
      "transition-property",
      "transition-duration",
      "transition-delay",
      "transition-timing-function",
    ],
    COMPOSED,
  ],
  ["animation", ["animation", "animation-delay"], COMPOSED],
];

const TABLE: ReadonlyMap<string, Lowered> = new Map<string, Lowered>([
  ...Object.entries(PLAIN).map(([name, kind]): [string, Lowered] => [name, { keys: [name], kind }]),
  ...SHARED.map(([name, keys, kind]): [string, Lowered] => [
    name,
    { keys, kind: kind ?? PLAIN[keys[0] ?? ""] ?? COMPOSED },
  ]),
  ...SIZE_NAMES.flatMap(([name, logical, kind]): [string, Lowered][] => [
    [name, { keys: [name], kind }],
    [logical, { keys: [name], kind }],
  ]),
  ...box("margin", "", length("auto")),
  ...box("padding", "", length()),
  ...box("scroll-margin", "", length()),
  ...box("scroll-padding", "", length("auto")),
  ...box("border", "width", length("thin", "medium", "thick")),
  ...box("border", "style", LINES),
  ...box("border", "color", COLOR),
  ...box("inset", "", length("auto")).map(([name, { keys, kind }]): [string, Lowered] => [
    name,
    { keys: keys.map((key) => key.slice("inset-".length)), kind },
  ]),
  ...SIDES.map((side): [string, Lowered] => [side, { keys: [side], kind: length("auto") }]),
  ["border-radius", { keys: CORNERS.map(([corner]) => `border-${corner}-radius`), kind: ROUND }],
  ...CORNERS.flatMap(([corner, logical]): [string, Lowered][] => {
    const lowered = { keys: [`border-${corner}-radius`], kind: ROUND };
    return [
      [`border-${corner}-radius`, lowered],
      [`border-${logical}-radius`, lowered],
    ];
  }),
]);

/** The properties `property` sets; empty for one the engine has no use for. */
export const loweredKeys = (property: string): readonly string[] => TABLE.get(property)?.keys ?? [];

/** Whether the side a property names depends on the direction of the text. */
export const isLogical = (property: string): boolean =>
  property.includes("inline") || /^border-(?:start|end)-(?:start|end)-radius$/u.test(property);

const CSS_WIDE = new Set(["inherit", "initial", "unset", "revert", "revert-layer"]);
const WORD = /^-?[a-z][a-z-]*$/u;
const DIMENSION =
  /^[+-]?(?:\d+\.?\d*|\.\d+)(?:px|rem|r?lh|em|ch|[sld]?v[wh]|v[ib]|[sld]?vm(?:in|ax)|in|cm|mm|q|pt|pc|%)?$/u;
/** Arithmetic of plain sizes, as Tailwind's spacing scale writes it. */
const ARITHMETIC =
  /^calc\((?:[\s()*/+-]|calc\(|infinity|\d+\.?\d*(?:px|rem|em|ch|[sld]?v[wh]|%)?|\.\d+)+\)$/u;
const COLOR_VALUE =
  /^(?:transparent|currentcolor|black|white|#(?:[0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})|(?:rgba?|hsla?|oklab|oklch)\([\d\s.,%/a-z-]+\))$/u;
const MIXED = /^color-mix\(in (?:srgb|oklab|oklch), (.+?) (?:\d+\.?\d*)%, transparent\)$/u;

/**
 * Whether the engine takes `value` for `property`; null when that is not plain. `value` has no
 * variables left, `known` says it is one Tailwind writes for a class of its own.
 */
export function takes(property: string, value: string, known: boolean): boolean | null {
  const lowered = TABLE.get(property);
  const text = value.trim().toLowerCase();
  if (lowered === undefined || CSS_WIDE.has(text)) return false;
  const { kind } = lowered;
  const word = WORD.test(text);
  switch (kind.type) {
    case "words":
      if (kind.words.includes(text)) return true;
      return word ? false : null;
    case "length":
      if (word) return kind.words.includes(text);
      return DIMENSION.test(text) || ARITHMETIC.test(text) ? true : null;
    case "number":
      if (property === "font-weight" && (text === "normal" || text === "bold")) return true;
      return /^-?\d+(?:\.\d+)?%?$/u.test(text) || ARITHMETIC.test(text) ? true : null;
    case "color":
      if (COLOR_VALUE.test(text)) return true;
      return COLOR_VALUE.test(MIXED.exec(text)?.[1] ?? "") ? true : null;
    case "composed":
      return known ? true : null;
    default:
      return unreachable(kind);
  }
}
