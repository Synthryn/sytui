import {
  DEFAULT_THEME,
  resolveStyleEnvironment,
  resolveTheme,
  resolveThemeGlyphText,
  resolveThemePaint,
  type ResolvedStyleEnvironment,
  type ResolvedTheme,
  type StyleEnvironment,
  type StyleTheme,
} from "@sytui/core";
import type { DeclaredStyle, PrimitiveProps } from "@sytui/spec";

import { resolveViewportElement } from "./elements.ts";
import type { UIElement, UIPropValue } from "./types.ts";

const textEncoder = new TextEncoder();

interface NativeInputProvenance {
  readonly focused: boolean;
}

const nativeInputProvenance = new WeakMap<UIElement, NativeInputProvenance>();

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
  const props = inheritNativePaint(ownProps, inheritedPaint);
  const paint = recordValue(recordValue(props.style)?.paint);
  const children = resolved.children.map((child) =>
    projectNativeTreeAt(child, presentation, viewport, paint ?? inheritedPaint),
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
  return projected;
}

/** The native compositor paints each retained text node independently. Carry
 * inherited parent paint onto descendants so a styled container remains
 * visible without making the semantic tree depend on compositor internals. */
function inheritNativePaint(
  props: UIElement["props"],
  inheritedPaint: Readonly<Record<string, UIPropValue>> | undefined,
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
    background === "default" && inheritedBackground !== undefined
      ? inheritedBackground
      : background;
  const nextEmphasis =
    emphasis !== undefined &&
    emphasis.length === 0 &&
    inheritedEmphasis !== undefined &&
    inheritedEmphasis.length > 0
      ? inheritedEmphasis
      : emphasis;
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

interface SemanticNativePresentation {
  readonly styleEnvironment: ResolvedStyleEnvironment;
  readonly theme: ResolvedTheme;
}

function nativePropsFor(
  element: UIElement,
  presentation: SemanticNativePresentation,
  columns: number,
): UIElement["props"] {
  let props = responsiveProps(element, columns < 40);
  if (element.kind === "text") {
    const text = typeof props.text === "string" ? props.text : "";
    const glyph = typeof props.glyph === "string" ? props.glyph : undefined;
    const resolvedText = resolveThemeGlyphText(
      text,
      presentation.styleEnvironment.ascii,
      glyph,
      presentation.theme.glyphs,
    );
    if (resolvedText !== text) props = Object.freeze({ ...props, text: resolvedText });
  } else if (element.kind === "input") {
    props = nativeInputProps(props, nativeInputProvenance.get(element));
    const value = typeof props.value === "string" ? props.value : "";
    const placeholder = typeof props.placeholder === "string" ? props.placeholder : "";
    const displayText = value.length === 0 ? placeholder : value;
    if (props.text !== displayText) props = Object.freeze({ ...props, text: displayText });
  } else if (element.kind === "view" && element.children.length === 0) {
    const label = typeof props.label === "string" ? props.label : "";
    if (props.text === undefined && label.length > 0) {
      props = Object.freeze({ ...props, text: label });
    }
  }
  const style = lowerNativeStyle(props.style, presentation);
  if (style !== undefined && style !== props.style) props = Object.freeze({ ...props, style });
  return props;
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

export function nativeElementForDraft(
  element: UIElement,
  props: PrimitiveProps,
  style: DeclaredStyle,
  drafts: ReadonlyMap<string, SemanticNativeDraft>,
  hostIdentity: string,
  focused?: boolean,
): UIElement {
  const children = element.children.map((child, index) => {
    const childIdentity = childHostIdentity(hostIdentity, child, index);
    return nativeElementForHostIdentity(childIdentity, drafts);
  });
  const resolvedProps: { [key: string]: UIPropValue } = {};
  for (const [name, value] of Object.entries(element.props)) {
    if (name === "className" || name === "responsive" || name === "style") continue;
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
  resolvedProps.style = styleForNative(style);
  const nativeElement = Object.freeze({
    ...element,
    props: Object.freeze(resolvedProps),
    children: Object.freeze(children),
  });
  if (nativeInputFocused !== undefined) {
    nativeInputProvenance.set(nativeElement, Object.freeze({ focused: nativeInputFocused }));
  }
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

function styleForNative(style: DeclaredStyle): UIPropValue {
  return Object.freeze({
    layout: Object.freeze({
      direction: style.layout.direction,
      width: lengthForNative(style.layout.width),
      height: lengthForNative(style.layout.height),
      gap: style.layout.gap,
      padding: style.layout.padding,
      overflow: style.layout.overflow,
    }),
    paint: Object.freeze({
      foreground: style.paint.foreground,
      background: style.paint.background,
      emphasis: Object.freeze([...style.paint.emphasis]),
    }),
    interaction: Object.freeze({
      disabled: style.interaction.disabled,
      focusable: style.interaction.focusable,
      pointerEvents: style.interaction.pointerEvents,
    }),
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

function childHostIdentity(parentIdentity: string, child: UIElement, index: number): string {
  return `${parentIdentity}/${child.key === null ? `index:${index}` : `key:${encodeURIComponent(child.key)}`}`;
}
