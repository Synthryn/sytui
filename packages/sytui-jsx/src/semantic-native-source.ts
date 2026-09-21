import {
  DEFAULT_THEME,
  resolveThemeGlyphText,
  type ResolvedStyleEnvironment,
  type ResolvedTheme,
} from "@sytui/core";

import { stringValue } from "./semantic-values.ts";
import type { UIElement, UIPropValue } from "./types.ts";

export const NATIVE_SOURCE_TEXT = "nativeSourceText";
export const NATIVE_SOURCE_MAP = "nativeSourceMap";
export const NATIVE_SOURCE_TRACKED = "nativeSourceTracked";

const MAX_NATIVE_SOURCE_MAP_BYTES = 65_536;
const textEncoder = new TextEncoder();

export interface NativeSourceProvenance {
  readonly sourceText: string;
  readonly tracked: boolean;
}

export interface SemanticNativePresentation {
  readonly styleEnvironment: ResolvedStyleEnvironment;
  readonly theme: ResolvedTheme;
}

const nativeSourceProvenance = new WeakMap<UIElement, NativeSourceProvenance>();

export function nativeTextProps(
  element: UIElement,
  props: UIElement["props"],
  presentation: SemanticNativePresentation,
): UIElement["props"] {
  const text = typeof props.text === "string" ? props.text : "";
  const sourceProvenance = nativeSourceProvenance.get(element);
  if (sourceProvenance?.tracked === false) {
    return Object.freeze({ ...props, text, [NATIVE_SOURCE_TRACKED]: false });
  }
  const sourceText = sourceProvenance?.sourceText ?? text;
  const glyph = typeof props.glyph === "string" ? props.glyph : undefined;
  const resolvedText = resolveThemeGlyphText(
    sourceText,
    presentation.styleEnvironment.ascii,
    glyph,
    presentation.theme.glyphs,
  );
  if (resolvedText === text && sourceText === resolvedText) return props;
  if (sourceText === resolvedText) return Object.freeze({ ...props, text: resolvedText });
  const sourceMap = nativeSourceMap(
    sourceText,
    resolvedText,
    glyph,
    presentation.theme,
    presentation.styleEnvironment.ascii,
  );
  return Object.freeze({
    ...props,
    text: resolvedText,
    [NATIVE_SOURCE_TEXT]: sourceText,
    [NATIVE_SOURCE_MAP]: sourceMap,
  });
}

export function nativeSourceProvenanceFor(
  element: UIElement,
  props: UIElement["props"],
): NativeSourceProvenance | undefined {
  const sourceText = stringValue(props[NATIVE_SOURCE_TEXT]);
  if (sourceText !== null) return Object.freeze({ sourceText, tracked: true });
  if (props[NATIVE_SOURCE_TRACKED] === false) {
    const text = stringValue(props.text);
    if (text !== null) return Object.freeze({ sourceText: text, tracked: false });
  }
  return nativeSourceProvenance.get(element);
}

export function setNativeSourceProvenance(
  element: UIElement,
  provenance: NativeSourceProvenance | undefined,
): void {
  if (provenance !== undefined) nativeSourceProvenance.set(element, provenance);
}

export function copyNativeSourceProvenance(source: UIElement, target: UIElement): void {
  const provenance = nativeSourceProvenance.get(source);
  if (provenance !== undefined) nativeSourceProvenance.set(target, provenance);
}

export function withoutNativeSourceMetadata(props: UIElement["props"]): UIElement["props"] {
  if (
    !(NATIVE_SOURCE_TEXT in props) &&
    !(NATIVE_SOURCE_MAP in props) &&
    !(NATIVE_SOURCE_TRACKED in props)
  ) {
    return props;
  }
  const next: { [key: string]: UIPropValue } = {};
  for (const [name, value] of Object.entries(props)) {
    if (name === NATIVE_SOURCE_TEXT || name === NATIVE_SOURCE_MAP || name === NATIVE_SOURCE_TRACKED)
      continue;
    next[name] = value;
  }
  return Object.freeze(next);
}

interface NativeSourceMapRange {
  readonly displayStart: number;
  readonly displayEnd: number;
  readonly sourceStart: number;
  readonly sourceEnd: number;
}

interface NativeSourceUnit {
  readonly value: string;
  readonly sourceStart: number;
  readonly sourceEnd: number;
}

function nativeSourceMap(
  source: string,
  display: string,
  glyphName: string | undefined,
  theme: SemanticNativePresentation["theme"],
  ascii: boolean,
): string {
  if (glyphName === undefined) {
    throw new Error("native glyph replacement is missing its theme identity");
  }
  const glyph = theme.glyphs[glyphName];
  if (glyph === undefined) {
    throw new Error("native glyph replacement is missing its theme definition");
  }
  let units = nativeSourceUnits(source);
  const replacement = ascii ? glyph.ascii : glyph.unicode;
  units = replaceNativeSourceUnits(units, glyph.unicode, replacement);
  const defaultGlyph = DEFAULT_THEME.glyphs[glyphName];
  if (defaultGlyph !== undefined && defaultGlyph.unicode !== glyph.unicode) {
    units = replaceNativeSourceUnits(units, defaultGlyph.unicode, replacement);
  }
  const resolved = units.map((unit) => unit.value).join("");
  if (resolved !== display) {
    throw new Error("native glyph replacement source mapping diverged from display text");
  }
  const sourceBytes = textEncoder.encode(source);
  const displayBytes = textEncoder.encode(display);
  const ranges = nativeSourceMapRanges(units, sourceBytes, displayBytes);
  const encoded = ranges
    .map(
      (range) =>
        `${range.displayStart},${range.displayEnd},${range.sourceStart},${range.sourceEnd}`,
    )
    .join(";");
  if (textEncoder.encode(encoded).byteLength > MAX_NATIVE_SOURCE_MAP_BYTES) {
    throw new Error("native glyph source mapping exceeds its bounded metadata limit");
  }
  return encoded;
}

function nativeSourceUnits(source: string): NativeSourceUnit[] {
  const units: NativeSourceUnit[] = [];
  let sourceOffset = 0;
  for (const character of source) {
    const sourceEnd = sourceOffset + textEncoder.encode(character).byteLength;
    for (let index = 0; index < character.length; index += 1) {
      units.push({ value: character[index] ?? "", sourceStart: sourceOffset, sourceEnd });
    }
    sourceOffset = sourceEnd;
  }
  return units;
}

function replaceNativeSourceUnits(
  units: readonly NativeSourceUnit[],
  pattern: string,
  replacement: string,
): NativeSourceUnit[] {
  const patternUnits = stringCodeUnits(pattern);
  if (patternUnits.length === 0) return [...units];
  const replacementUnits = stringCodeUnits(replacement);
  const result: NativeSourceUnit[] = [];
  for (let index = 0; index < units.length;) {
    if (!nativeSourceUnitsMatch(units, index, patternUnits)) {
      const unit = units[index];
      if (unit !== undefined) result.push(unit);
      index += 1;
      continue;
    }
    const first = units[index];
    const last = units[index + patternUnits.length - 1];
    if (first === undefined || last === undefined) break;
    const sourceStart = Math.min(
      ...units.slice(index, index + patternUnits.length).map((unit) => unit.sourceStart),
    );
    const sourceEnd = Math.max(
      ...units.slice(index, index + patternUnits.length).map((unit) => unit.sourceEnd),
    );
    for (const value of replacementUnits) result.push({ value, sourceStart, sourceEnd });
    index += patternUnits.length;
  }
  return result;
}

function nativeSourceUnitsMatch(
  units: readonly NativeSourceUnit[],
  offset: number,
  pattern: readonly string[],
): boolean {
  for (let index = 0; index < pattern.length; index += 1) {
    if (units[offset + index]?.value !== pattern[index]) return false;
  }
  return true;
}

function stringCodeUnits(value: string): string[] {
  const units: string[] = [];
  for (let index = 0; index < value.length; index += 1) {
    units.push(value[index] ?? "");
  }
  return units;
}

function nativeSourceMapRanges(
  units: readonly NativeSourceUnit[],
  sourceBytes: Uint8Array,
  displayBytes: Uint8Array,
): readonly NativeSourceMapRange[] {
  const ranges: NativeSourceMapRange[] = [];
  let displayOffset = 0;
  let unitIndex = 0;
  while (unitIndex < units.length) {
    const first = units[unitIndex];
    if (first === undefined) break;
    let character = first.value;
    let nextIndex = unitIndex + 1;
    if (
      isHighSurrogate(first.value) &&
      nextIndex < units.length &&
      isLowSurrogate(units[nextIndex]?.value ?? "")
    ) {
      character += units[nextIndex]?.value ?? "";
      nextIndex += 1;
    }
    const displayEnd = displayOffset + textEncoder.encode(character).byteLength;
    const sourceStart = first.sourceStart;
    const sourceEnd = Math.max(...units.slice(unitIndex, nextIndex).map((unit) => unit.sourceEnd));
    const previous = ranges.at(-1);
    if (
      previous !== undefined &&
      previous.sourceStart === sourceStart &&
      previous.sourceEnd === sourceEnd &&
      previous.displayEnd === displayOffset
    ) {
      ranges[ranges.length - 1] = Object.freeze({ ...previous, displayEnd });
    } else {
      ranges.push(
        Object.freeze({
          displayStart: displayOffset,
          displayEnd,
          sourceStart,
          sourceEnd,
        }),
      );
    }
    displayOffset = displayEnd;
    unitIndex = nextIndex;
  }
  return ranges.filter(
    (range) =>
      !sameByteRange(
        displayBytes,
        range.displayStart,
        range.displayEnd,
        sourceBytes,
        range.sourceStart,
        range.sourceEnd,
      ),
  );
}

function sameByteRange(
  left: Uint8Array,
  leftStart: number,
  leftEnd: number,
  right: Uint8Array,
  rightStart: number,
  rightEnd: number,
): boolean {
  if (leftEnd - leftStart !== rightEnd - rightStart) return false;
  for (let index = 0; index < leftEnd - leftStart; index += 1) {
    if (left[leftStart + index] !== right[rightStart + index]) return false;
  }
  return true;
}

function isHighSurrogate(value: string): boolean {
  const code = value.charCodeAt(0);
  return code >= 0xd800 && code <= 0xdbff;
}

function isLowSurrogate(value: string): boolean {
  const code = value.charCodeAt(0);
  return code >= 0xdc00 && code <= 0xdfff;
}
