import {
  DEFAULT_THEME,
  resolveStyleEnvironment,
  resolveTheme,
  resolveThemeGlyphText,
  resolveThemePaint,
  type ResolvedStyleEnvironment,
  type ResolvedTheme,
  type CompiledDeclaredStyle,
  type StyleEnvironment,
  type StyleRichPaintIR,
  type StyleTheme,
} from "@sytui/core";
import type { DeclaredStyle, PrimitiveProps } from "@sytui/spec";

import { resolveViewportElement } from "./elements.ts";
import { borderWidthsForNative } from "./style-rich.ts";
import { copyElementLifecycleMetadata, copyElementUnmountMetadata } from "./element-lifecycle.ts";
import { childIdentityFor } from "./child-identity.ts";
import type { UIElement, UIPropValue } from "./types.ts";

const textEncoder = new TextEncoder();
const NATIVE_SOURCE_TEXT = "nativeSourceText";
const NATIVE_SOURCE_MAP = "nativeSourceMap";
const NATIVE_SOURCE_TRACKED = "nativeSourceTracked";
const MAX_NATIVE_SOURCE_MAP_BYTES = 65_536;

interface NativeInputProvenance {
  readonly focused: boolean;
}

const nativeInputProvenance = new WeakMap<UIElement, NativeInputProvenance>();

interface NativeSourceProvenance {
  readonly sourceText: string;
  readonly tracked: boolean;
}

const nativeSourceProvenance = new WeakMap<UIElement, NativeSourceProvenance>();

interface SemanticNativeDraft {
  readonly nativeElement: UIElement;
}

export function projectNativeTree(
  element: UIElement,
  theme: StyleTheme = DEFAULT_THEME,
  styleEnvironment: StyleEnvironment = {},
  viewport: Readonly<{ readonly columns: number; readonly rows: number }> = {
    columns: 80,
    rows: 24,
  },
): UIElement {
  const environmentResult = resolveStyleEnvironment(styleEnvironment, theme.colorDepth);
  if (!environmentResult.ok) {
    throw new Error(
      `native style environment is invalid: ${environmentResult.error.received.join(", ")}`,
    );
  }
  const themeResult = resolveTheme(theme, environmentResult.value);
  if (!themeResult.ok) {
    throw new Error(`native theme is invalid: ${themeResult.error.received.join(", ")}`);
  }
  const presentation = Object.freeze({
    styleEnvironment: environmentResult.value,
    theme: themeResult.value,
  });
  return projectNativeTreeAt(element, presentation, viewport);
}

function projectNativeTreeAt(
  source: UIElement,
  presentation: SemanticNativePresentation,
  viewport: Readonly<{ readonly columns: number; readonly rows: number }>,
  inheritedPaint?: Readonly<Record<string, UIPropValue>>,
): UIElement {
  const resolved = resolveViewportElement(source, { viewport });
  const ownProps = nativePropsFor(resolved, presentation, viewport.columns);
  const props = inheritNativePaint(ownProps, inheritedPaint, resolved.kind !== "overlay");
  const sourceProvenance = nativeSourceProvenanceFor(resolved, props);
  const paint = recordValue(recordValue(props.style)?.paint);
  const inheritedChildPaint =
    resolved.kind === "overlay" && paint === null
      ? overlayBoundaryPaint(inheritedPaint)
      : (paint ?? inheritedPaint);
  const children = resolved.children.map((child) =>
    projectNativeTreeAt(child, presentation, viewport, inheritedChildPaint),
  );
  const childrenChanged = children.some((child, index) => child !== resolved.children[index]);
  const nativeKind =
    resolved.kind === "view" &&
    children.length === 0 &&
    typeof props.text === "string" &&
    props.text.length > 0
      ? "text"
      : resolved.kind;
  if (props === resolved.props && !childrenChanged && nativeKind === resolved.kind) return resolved;
  const projected = Object.freeze({
    ...resolved,
    kind: nativeKind,
    props,
    children: Object.freeze(children),
  });
  copyNativeInputProvenance(resolved, projected);
  copyElementLifecycleMetadata(resolved, projected);
  copyElementUnmountMetadata(resolved, projected);
  if (sourceProvenance !== undefined) nativeSourceProvenance.set(projected, sourceProvenance);
  return projected;
}

/** The native compositor paints each retained text node independently. Carry
 * inherited parent paint onto descendants so a styled container remains
 * visible without making the semantic tree depend on compositor internals. */
function inheritNativePaint(
  props: UIElement["props"],
  inheritedPaint: Readonly<Record<string, UIPropValue>> | undefined,
  inheritBackground: boolean,
): UIElement["props"] {
  if (inheritedPaint === undefined) return props;
  const style = recordValue(props.style);
  const paint = recordValue(style?.paint);
  const foreground = stringValue(paint?.foreground);
  const background = stringValue(paint?.background);
  const emphasis = arrayValue(paint?.emphasis);
  const inheritedForeground = stringValue(inheritedPaint.foreground);
  const inheritedBackground = stringValue(inheritedPaint.background);
  const inheritedEmphasis = arrayValue(inheritedPaint.emphasis);
  const nextForeground =
    foreground === "default" && inheritedForeground !== undefined
      ? inheritedForeground
      : foreground;
  const nextBackground =
    inheritBackground && background === "default" && inheritedBackground !== undefined
      ? inheritedBackground
      : background;
  const nextEmphasis = mergeNativeEmphasis(inheritedEmphasis, emphasis);
  if (nextForeground === foreground && nextBackground === background && nextEmphasis === emphasis)
    return props;
  if (style === null || paint === null) return props;
  const nextPaint = Object.freeze({
    ...paint,
    ...(nextForeground === undefined ? {} : { foreground: nextForeground }),
    ...(nextBackground === undefined ? {} : { background: nextBackground }),
    ...(nextEmphasis === undefined ? {} : { emphasis: nextEmphasis }),
  });
  return Object.freeze({ ...props, style: Object.freeze({ ...style, paint: nextPaint }) });
}

function overlayBoundaryPaint(
  inheritedPaint: Readonly<Record<string, UIPropValue>> | undefined,
): Readonly<Record<string, UIPropValue>> | undefined {
  if (inheritedPaint === undefined || inheritedPaint.background === "default") {
    return inheritedPaint;
  }
  return Object.freeze({ ...inheritedPaint, background: "default" });
}

function mergeNativeEmphasis(
  inherited: readonly UIPropValue[] | undefined,
  own: readonly UIPropValue[] | undefined,
): readonly UIPropValue[] | undefined {
  if (inherited === undefined || inherited.length === 0) return own;
  if (own === undefined || own.length === 0) return inherited;
  const merged = [...inherited];
  for (const value of own) if (!merged.includes(value)) merged.push(value);
  return Object.freeze(merged);
}

interface SemanticNativePresentation {
  readonly styleEnvironment: ResolvedStyleEnvironment;
  readonly theme: ResolvedTheme;
}

function nativePropsFor(
  element: UIElement,
  presentation: SemanticNativePresentation,
  columns: number,
): UIElement["props"] {
  let props = withoutNativeSourceMetadata(responsiveProps(element, columns < 40));
  if (element.kind === "text") {
    props = nativeTextProps(element, props, presentation);
  } else if (element.kind === "input") {
    props = nativeInputProps(props, nativeInputProvenance.get(element));
    const value = typeof props.value === "string" ? props.value : "";
    const placeholder = typeof props.placeholder === "string" ? props.placeholder : "";
    const displayText = value.length === 0 ? placeholder : value;
    if (
      props.text !== displayText ||
      (value.length === 0 && displayText.length > 0) ||
      (value.length > 0 && props[NATIVE_SOURCE_TRACKED] !== undefined)
    ) {
      props = Object.freeze({
        ...props,
        text: displayText,
        ...(value.length === 0 && displayText.length > 0 ? { [NATIVE_SOURCE_TRACKED]: false } : {}),
      });
    }
  } else if (element.kind === "view" && element.children.length === 0) {
    const label = typeof props.label === "string" ? props.label : "";
    if (props.text === undefined && label.length > 0) {
      props = Object.freeze({
        ...props,
        text: label,
        [NATIVE_SOURCE_TRACKED]: false,
      });
    } else if (typeof props.text === "string" && props.text.length > 0) {
      props = Object.freeze({ ...props, [NATIVE_SOURCE_TRACKED]: false });
    }
  }
  const style = lowerNativeStyle(props.style, presentation);
  if (style !== undefined && style !== props.style) props = Object.freeze({ ...props, style });
  return props;
}

function nativeTextProps(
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

function withoutNativeSourceMetadata(props: UIElement["props"]): UIElement["props"] {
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

function responsiveProps(element: UIElement, narrow: boolean): UIElement["props"] {
  const responsive = recordValue(element.props.responsive);
  if (responsive === null) return element.props;
  const responsiveName = (name: string): string | null => {
    const key = `${narrow ? "narrow" : "wide"}${name.slice(0, 1).toUpperCase()}${name.slice(1)}`;
    const value = responsive[key];
    return typeof value === "string"
      ? value
      : typeof element.props[name] === "string"
        ? element.props[name]
        : null;
  };
  const next: { [key: string]: UIPropValue } = { ...element.props };
  if (element.kind === "input") {
    const value = responsiveName("value");
    if (value !== null) next.value = value;
  } else if (element.kind === "text") {
    const text = responsiveName("text");
    if (text !== null) next.text = text;
  } else if (element.kind === "view") {
    const label = responsiveName("label");
    if (label !== null) next.label = label;
  }
  return Object.freeze(next);
}

function lowerNativeStyle(
  value: UIPropValue | undefined,
  presentation: SemanticNativePresentation,
): UIPropValue | undefined {
  const source = recordValue(value);
  const paint = recordValue(source?.paint);
  if (source === null || paint === null) return value;
  const foreground = typeof paint.foreground === "string" ? paint.foreground : null;
  const background = typeof paint.background === "string" ? paint.background : null;
  if (foreground === null || background === null) return value;
  const emphasis = emphasisValues(paint.emphasis);
  const resolvedPaint = resolveThemePaint(
    { foreground, background, emphasis },
    presentation.styleEnvironment,
    presentation.theme,
  );
  const nextPaint = Object.freeze({
    ...paint,
    foreground: resolvedPaint.foreground,
    background: resolvedPaint.background,
  });
  return Object.freeze({ ...source, paint: nextPaint });
}

function stringValue(value: UIPropValue | undefined): string | undefined {
  return typeof value === "string" ? value : undefined;
}

function arrayValue(value: UIPropValue | undefined): readonly UIPropValue[] | undefined {
  return Array.isArray(value) ? value : undefined;
}

function recordValue(value: UIPropValue | undefined): Readonly<Record<string, UIPropValue>> | null {
  return isRecordValue(value) ? value : null;
}

function isRecordValue(
  value: UIPropValue | undefined,
): value is Readonly<Record<string, UIPropValue>> {
  return (
    value !== undefined && typeof value === "object" && value !== null && !Array.isArray(value)
  );
}

function emphasisValues(value: UIPropValue | undefined): DeclaredStyle["paint"]["emphasis"] {
  if (!Array.isArray(value)) return Object.freeze([]);
  const emphasis: DeclaredStyle["paint"]["emphasis"][number][] = [];
  for (const item of value) {
    if (
      typeof item === "string" &&
      (item === "bold" ||
        item === "dim" ||
        item === "inverse" ||
        item === "italic" ||
        item === "underline")
    ) {
      emphasis.push(item);
    }
  }
  return Object.freeze(emphasis);
}

export function nativeElementForHostIdentity(
  identity: string,
  drafts: ReadonlyMap<string, SemanticNativeDraft>,
): UIElement {
  const draft = drafts.get(identity);
  if (draft === undefined) throw new Error(`native host identity ${identity} is missing`);
  return draft.nativeElement;
}

/** Keep renderer-only padding edges out of the public scene contract. */
export function sceneStyleFor(style: CompiledDeclaredStyle): DeclaredStyle {
  return Object.freeze({
    layout: Object.freeze({
      direction: style.layout.direction,
      width: style.layout.width,
      height: style.layout.height,
      gap: style.layout.gap,
      padding: style.layout.padding,
      overflow: style.layout.overflow,
      overflowX: style.layout.overflowX,
      overflowY: style.layout.overflowY,
      scrollbarWidth: style.layout.scrollbarWidth,
    }),
    paint: style.paint,
    interaction: style.interaction,
  });
}

export function nativeElementForDraft(
  element: UIElement,
  props: PrimitiveProps,
  style: CompiledDeclaredStyle,
  drafts: ReadonlyMap<string, SemanticNativeDraft>,
  hostIdentity: string,
  focused?: boolean,
  richPaint?: StyleRichPaintIR,
  motionClassName?: string,
): UIElement {
  const children = element.children.map((child, index) => {
    const childIdentity = childIdentityFor(hostIdentity, child, index);
    return nativeElementForHostIdentity(childIdentity, drafts);
  });
  const resolvedProps: { [key: string]: UIPropValue } = {};
  for (const [name, value] of Object.entries(element.props)) {
    if (
      name === "className" ||
      name === "responsive" ||
      name === "style" ||
      name === NATIVE_SOURCE_TEXT ||
      name === NATIVE_SOURCE_MAP ||
      name === NATIVE_SOURCE_TRACKED
    )
      continue;
    resolvedProps[name] = value;
  }
  let nativeInputFocused: boolean | undefined;
  switch (props.kind) {
    case "input":
      const priorProvenance = nativeInputProvenance.get(element);
      const effectiveFocused = focused ?? priorProvenance?.focused ?? false;
      nativeInputFocused = effectiveFocused;
      clearNativeInputState(resolvedProps);
      resolvedProps.value = props.value;
      resolvedProps.placeholder = props.placeholder;
      // The native retained tree has no input-specific paint node. Keep the
      // semantic value while exposing its display text to the native layout
      // engine's view measurement and frame pipeline.
      resolvedProps.text = props.value.length === 0 ? props.placeholder : props.value;
      resolvedProps.inputFocused = effectiveFocused;
      appendNativeInputSelection(resolvedProps, element, props.value, effectiveFocused);
      break;
    case "text":
      resolvedProps.text = props.text;
      break;
    case "view":
      resolvedProps.label = props.label;
      break;
    case "custom-surface":
    case "portal":
    case "scroll-area":
      break;
    case "overlay":
      // The overlay's children size to their native content instead of the
      // surrounding flow width before explicit placement is admitted.
      resolvedProps.overlay = true;
      break;
  }
  resolvedProps.style = styleForNative(style, richPaint);
  if (motionClassName !== undefined) resolvedProps.className = motionClassName;
  const nativeElement = Object.freeze({
    ...element,
    props: Object.freeze(resolvedProps),
    children: Object.freeze(children),
  });
  if (nativeInputFocused !== undefined) {
    nativeInputProvenance.set(nativeElement, Object.freeze({ focused: nativeInputFocused }));
  }
  copyNativeSourceProvenance(element, nativeElement);
  return nativeElement;
}

function nativeInputProps(
  props: UIElement["props"],
  provenance: NativeInputProvenance | undefined,
): UIElement["props"] {
  const inputFocused = provenance?.focused === true;
  const inputCursor = props.inputCursor;
  const inputSelectionStart = props.inputSelectionStart;
  const inputSelectionEnd = props.inputSelectionEnd;
  const inputViewportTopLine = props.inputViewportTopLine;
  const inputViewportLeftColumn = props.inputViewportLeftColumn;
  const next = { ...props };
  clearNativeInputState(next);
  next.inputFocused = inputFocused;
  if (provenance !== undefined) {
    if (inputSelectionStart !== undefined) next.inputSelectionStart = inputSelectionStart;
    if (inputSelectionEnd !== undefined) next.inputSelectionEnd = inputSelectionEnd;
    if (inputViewportTopLine !== undefined) next.inputViewportTopLine = inputViewportTopLine;
    if (inputViewportLeftColumn !== undefined)
      next.inputViewportLeftColumn = inputViewportLeftColumn;
    if (inputFocused && inputCursor !== undefined) next.inputCursor = inputCursor;
  }
  return Object.freeze(next);
}

function clearNativeInputState(props: { [key: string]: UIPropValue }): void {
  delete props.inputFocused;
  delete props.inputCursor;
  delete props.inputSelectionStart;
  delete props.inputSelectionEnd;
  delete props.inputViewportTopLine;
  delete props.inputViewportLeftColumn;
}

function copyNativeInputProvenance(source: UIElement, target: UIElement): void {
  const provenance = nativeInputProvenance.get(source);
  if (provenance !== undefined) nativeInputProvenance.set(target, provenance);
}

function nativeSourceProvenanceFor(
  element: UIElement,
  props: UIElement["props"],
): NativeSourceProvenance | undefined {
  const sourceText = stringValue(props[NATIVE_SOURCE_TEXT]);
  if (sourceText !== undefined) return Object.freeze({ sourceText, tracked: true });
  if (props[NATIVE_SOURCE_TRACKED] === false) {
    const text = stringValue(props.text);
    if (text !== undefined) return Object.freeze({ sourceText: text, tracked: false });
  }
  return nativeSourceProvenance.get(element);
}

function copyNativeSourceProvenance(source: UIElement, target: UIElement): void {
  const provenance = nativeSourceProvenance.get(source);
  if (provenance !== undefined) nativeSourceProvenance.set(target, provenance);
}

function appendNativeInputSelection(
  props: { [key: string]: UIPropValue },
  element: UIElement,
  value: string,
  focused: boolean,
): void {
  const cursor = inputOffset(element.props.cursor, "cursor", value.length);
  const selection = recordValue(element.props.selection);
  if (element.props.selection !== undefined && selection === null) {
    throw new Error("input selection must be a bounded object");
  }
  const selectionStart =
    inputOffset(element.props.selectionStart, "selectionStart", value.length) ??
    inputOffset(selection?.start, "selection.start", value.length);
  const selectionEnd =
    inputOffset(element.props.selectionEnd, "selectionEnd", value.length) ??
    inputOffset(selection?.end, "selection.end", value.length);
  if (selectionStart !== undefined) {
    props.inputSelectionStart = utf8Offset(value, selectionStart);
  }
  if (selectionEnd !== undefined) {
    props.inputSelectionEnd = utf8Offset(value, selectionEnd);
  }
  const caret = cursor ?? selectionEnd ?? selectionStart ?? value.length;
  if (focused) props.inputCursor = utf8Offset(value, caret);

  const viewport = recordValue(element.props.viewport);
  if (element.props.viewport !== undefined && viewport === null) {
    throw new Error("input viewport must be a bounded object");
  }
  if (viewport === null) return;
  const topLine = nonNegativeInteger(viewport.topLine, "viewport.topLine");
  const leftColumn = nonNegativeInteger(viewport.leftColumn, "viewport.leftColumn");
  if (topLine !== undefined) props.inputViewportTopLine = topLine;
  if (leftColumn !== undefined) props.inputViewportLeftColumn = leftColumn;
}

function inputOffset(
  value: UIPropValue | undefined,
  label: string,
  length: number,
): number | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0 || value > length) {
    throw new Error(`input ${label} must be a bounded UTF-16 offset`);
  }
  return value;
}

function nonNegativeInteger(value: UIPropValue | undefined, label: string): number | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) {
    throw new Error(`input ${label} must be a non-negative safe integer`);
  }
  return value;
}

function utf8Offset(value: string, offset: number): number {
  let utf16Offset = 0;
  let byteOffset = 0;
  for (const character of value) {
    if (offset <= utf16Offset) return byteOffset;
    const nextUtf16Offset = utf16Offset + character.length;
    if (offset < nextUtf16Offset) return byteOffset;
    utf16Offset = nextUtf16Offset;
    byteOffset += textEncoder.encode(character).byteLength;
  }
  return byteOffset;
}

function styleForNative(style: CompiledDeclaredStyle, richPaint?: StyleRichPaintIR): UIPropValue {
  const paint = {
    foreground: style.paint.foreground,
    background: style.paint.background,
    emphasis: Object.freeze([...style.paint.emphasis]),
    ...(richPaint === undefined
      ? {}
      : {
          ...(richPaint.border === null ? {} : { border: richPaint.border }),
          ...borderWidthsForNative(richPaint),
          truncate: richPaint.truncate,
          radius: richPaint.radius,
          opacity: richPaint.opacity,
          ...(richPaint.gradient === null
            ? {}
            : { gradient: gradientForNative(richPaint.gradient) }),
          ...(richPaint.shadow === null ? {} : { shadow: shadowForNative(richPaint.shadow) }),
        }),
  };
  return Object.freeze({
    layout: Object.freeze({
      direction: style.layout.direction,
      width: lengthForNative(style.layout.width),
      height: lengthForNative(style.layout.height),
      gap: style.layout.gap,
      padding: style.layout.padding,
      justify: style.layout.justify,
      align: style.layout.align,
      textAlign: style.layout.textAlign,
      paddingTop: style.layout.paddingTop,
      paddingRight: style.layout.paddingRight,
      paddingBottom: style.layout.paddingBottom,
      paddingLeft: style.layout.paddingLeft,
      overflow: style.layout.overflow,
      overflowX: style.layout.overflowX,
      overflowY: style.layout.overflowY,
      scrollbarWidth: style.layout.scrollbarWidth,
      ...(style.layout.minWidth === null ? {} : { minWidth: style.layout.minWidth }),
      ...(style.layout.minHeight === null ? {} : { minHeight: style.layout.minHeight }),
    }),
    paint: Object.freeze(paint),
    interaction: Object.freeze({
      disabled: style.interaction.disabled,
      focusable: style.interaction.focusable,
      pointerEvents: style.interaction.pointerEvents,
    }),
  });
}

function gradientForNative(value: StyleRichPaintIR["gradient"]): UIPropValue {
  if (value === null) return null;
  return Object.freeze({
    stops: Object.freeze(
      value.stops.map((stop) => Object.freeze({ color: stop.color, position: stop.position })),
    ),
  });
}

function shadowForNative(value: NonNullable<StyleRichPaintIR["shadow"]>): UIPropValue {
  return Object.freeze({
    blurRadius: value.blurRadius,
    color: value.color,
    offset: Object.freeze({ x: value.offset.x, y: value.offset.y }),
    spread: value.spread,
  });
}

function lengthForNative(value: DeclaredStyle["layout"]["width"]): UIPropValue {
  switch (value.kind) {
    case "auto":
      return Object.freeze({ kind: "auto" });
    case "cells":
      return Object.freeze({ kind: "cells", value: value.value });
    case "percent":
      return Object.freeze({ kind: "percent", basisPoints: value.basisPoints });
    case "fraction":
      return Object.freeze({ kind: "fraction", weight: value.weight });
  }
}
