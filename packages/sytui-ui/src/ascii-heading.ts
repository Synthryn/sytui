import { boundedGraphemePrefix } from "@sytui/controllers";
import type { UICommonProps, UIElement } from "@sytui/jsx";

import { withRole } from "./component-helpers.ts";
import { Text } from "./controls.ts";
import type { CatalogueComponent } from "./component-types.ts";
import { boundedColumns } from "./catalogue/shell-policy.ts";
import { withResponsiveColumns } from "./responsive.ts";

/** Keep bundled headings small enough to remain useful on a terminal. */
export const MAX_ASCII_HEADING_TEXT_LENGTH = 24;
/** A heading is replaced by ordinary text at this compact width. */
export const MIN_ASCII_HEADING_COLUMNS = 21;
export const DEFAULT_ASCII_HEADING_FONT = "standard" as const;

export type AsciiHeadingFont = "standard" | "compact";

export interface AsciiHeadingProps extends UICommonProps {
  readonly text?: string;
  readonly label?: string;
  readonly font?: AsciiHeadingFont;
  /** Terminal width used to select the text fallback. */
  readonly columns?: number;
  /** Avoid decorative art when output is intended for a monochrome stream. */
  readonly noColor?: boolean;
}

type GlyphMap = Readonly<Record<string, readonly string[]>>;

// Five rows keep the default heading legible without shipping a general font engine.
const STANDARD_FONT: GlyphMap = Object.freeze({
  " ": ["00000", "00000", "00000", "00000", "00000"],
  "!": ["00100", "00100", "00100", "00000", "00100"],
  "-": ["00000", "00000", "11111", "00000", "00000"],
  ".": ["00000", "00000", "00000", "00000", "00100"],
  "/": ["00001", "00010", "00100", "01000", "10000"],
  ":": ["00000", "00100", "00000", "00100", "00000"],
  "?": ["01110", "10001", "00010", "00000", "00100"],
  "0": ["01110", "10011", "10101", "11001", "01110"],
  "1": ["00100", "01100", "00100", "00100", "01110"],
  "2": ["01110", "10001", "00010", "00100", "11111"],
  "3": ["11110", "00001", "00110", "00001", "11110"],
  "4": ["00010", "00110", "01010", "11111", "00010"],
  "5": ["11111", "10000", "11110", "00001", "11110"],
  "6": ["01110", "10000", "11110", "10001", "01110"],
  "7": ["11111", "00001", "00010", "00100", "00100"],
  "8": ["01110", "10001", "01110", "10001", "01110"],
  "9": ["01110", "10001", "01111", "00001", "01110"],
  A: ["01110", "10001", "11111", "10001", "10001"],
  B: ["11110", "10001", "11110", "10001", "11110"],
  C: ["01111", "10000", "10000", "10000", "01111"],
  D: ["11110", "10001", "10001", "10001", "11110"],
  E: ["11111", "10000", "11110", "10000", "11111"],
  F: ["11111", "10000", "11110", "10000", "10000"],
  G: ["01111", "10000", "10111", "10001", "01111"],
  H: ["10001", "10001", "11111", "10001", "10001"],
  I: ["11111", "00100", "00100", "00100", "11111"],
  J: ["00111", "00010", "00010", "10010", "01100"],
  K: ["10001", "10010", "11100", "10010", "10001"],
  L: ["10000", "10000", "10000", "10000", "11111"],
  M: ["10001", "11011", "10101", "10001", "10001"],
  N: ["10001", "11001", "10101", "10011", "10001"],
  O: ["01110", "10001", "10001", "10001", "01110"],
  P: ["11110", "10001", "11110", "10000", "10000"],
  Q: ["01110", "10001", "10001", "10011", "01111"],
  R: ["11110", "10001", "11110", "10010", "10001"],
  S: ["01111", "10000", "01110", "00001", "11110"],
  T: ["11111", "00100", "00100", "00100", "00100"],
  U: ["10001", "10001", "10001", "10001", "01110"],
  V: ["10001", "10001", "10001", "01010", "00100"],
  W: ["10001", "10001", "10101", "11011", "10001"],
  X: ["10001", "01010", "00100", "01010", "10001"],
  Y: ["10001", "01010", "00100", "00100", "00100"],
  Z: ["11111", "00010", "00100", "01000", "11111"],
});

const COMPACT_FONT: GlyphMap = Object.freeze({
  " ": ["000", "000", "000", "000", "000"],
  "!": ["010", "010", "010", "000", "010"],
  "-": ["000", "000", "111", "000", "000"],
  ".": ["000", "000", "000", "000", "010"],
  "?": ["110", "001", "010", "000", "010"],
  "0": ["110", "101", "101", "101", "110"],
  "1": ["010", "110", "010", "010", "111"],
  "2": ["110", "001", "010", "100", "111"],
  "3": ["110", "001", "010", "001", "110"],
  "4": ["101", "101", "111", "001", "001"],
  "5": ["111", "100", "110", "001", "110"],
  "6": ["110", "100", "111", "101", "110"],
  "7": ["111", "001", "010", "010", "010"],
  "8": ["110", "101", "110", "101", "110"],
  "9": ["110", "101", "111", "001", "110"],
  A: ["010", "101", "111", "101", "101"],
  B: ["110", "101", "110", "101", "110"],
  C: ["111", "100", "100", "100", "111"],
  D: ["110", "101", "101", "101", "110"],
  E: ["111", "100", "110", "100", "111"],
  F: ["111", "100", "110", "100", "100"],
  G: ["111", "100", "101", "101", "111"],
  H: ["101", "101", "111", "101", "101"],
  I: ["111", "010", "010", "010", "111"],
  J: ["011", "001", "001", "101", "010"],
  K: ["101", "101", "110", "101", "101"],
  L: ["100", "100", "100", "100", "111"],
  M: ["101", "111", "111", "101", "101"],
  N: ["101", "111", "111", "111", "101"],
  O: ["010", "101", "101", "101", "010"],
  P: ["110", "101", "110", "100", "100"],
  Q: ["010", "101", "101", "111", "011"],
  R: ["110", "101", "110", "101", "101"],
  S: ["111", "100", "010", "001", "111"],
  T: ["111", "010", "010", "010", "010"],
  U: ["101", "101", "101", "101", "111"],
  V: ["101", "101", "101", "101", "010"],
  W: ["101", "101", "111", "111", "101"],
  X: ["101", "101", "010", "101", "101"],
  Y: ["101", "101", "010", "010", "010"],
  Z: ["111", "001", "010", "100", "111"],
});

const FONT_MAPS: Readonly<Record<AsciiHeadingFont, GlyphMap>> = Object.freeze({
  standard: STANDARD_FONT,
  compact: COMPACT_FONT,
});

/** Render a bounded, deterministic ASCII heading or its ordinary text fallback. */
export const AsciiHeading: CatalogueComponent<AsciiHeadingProps> = (
  props: AsciiHeadingProps,
): UIElement => {
  if (props.columns === undefined) {
    return withResponsiveColumns(props, (resolvedProps) => AsciiHeading(resolvedProps));
  }

  const {
    children: _children,
    columns,
    font: sourceFont = DEFAULT_ASCII_HEADING_FONT,
    label: sourceLabel,
    noColor = false,
    text: sourceText,
    ...rest
  } = props;
  const text = normalizedText(sourceText);
  const label = normalizedText(sourceLabel ?? text);
  const font = sourceFont === "compact" ? sourceFont : DEFAULT_ASCII_HEADING_FONT;
  const safeColumns = boundedColumns(columns);
  const glyphMap = FONT_MAPS[font];
  const upper = text.toUpperCase();
  const canRender =
    !noColor && safeColumns >= MIN_ASCII_HEADING_COLUMNS && supportedText(upper, glyphMap);
  const rendered = canRender ? renderHeading(upper, glyphMap) : text;
  if (canRender && rendered.split("\n").some((line) => line.length > safeColumns)) {
    return Text({ ...rest, label, semantics: withRole(rest.semantics, "region", label), text });
  }
  return Text({
    ...rest,
    label,
    semantics: withRole(rest.semantics, "region", label),
    text: rendered,
  });
};

function normalizedText(value: unknown): string {
  if (typeof value !== "string") return "Heading";
  const normalized = boundedGraphemePrefix(
    value.replace(/\p{Cc}/gu, " ").trim(),
    MAX_ASCII_HEADING_TEXT_LENGTH,
  );
  return normalized.length === 0 ? "Heading" : normalized;
}

function supportedText(value: string, glyphMap: GlyphMap): boolean {
  return Array.from(value).every((character) => glyphMap[character] !== undefined);
}

function renderHeading(value: string, glyphMap: GlyphMap): string {
  const characters = Array.from(value);
  const rows = glyphMap[characters[0] ?? " "]?.length ?? 0;
  return Array.from({ length: rows }, (_, row) =>
    characters
      .map((character) => glyphMap[character]?.[row] ?? "")
      .join(" ")
      .replace(/0/gu, " ")
      .replace(/1/gu, "#")
      .trimEnd(),
  ).join("\n");
}
