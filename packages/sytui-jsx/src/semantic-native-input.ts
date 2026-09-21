import { recordValue } from "./semantic-values.ts";
import type { UIElement, UIPropValue } from "./types.ts";

const textEncoder = new TextEncoder();

export interface NativeInputProvenance {
  readonly focused: boolean;
}

const nativeInputProvenance = new WeakMap<UIElement, NativeInputProvenance>();

export function nativeInputProvenanceFor(element: UIElement): NativeInputProvenance | undefined {
  return nativeInputProvenance.get(element);
}

export function setNativeInputProvenance(element: UIElement, focused: boolean): void {
  nativeInputProvenance.set(element, Object.freeze({ focused }));
}

export function nativeInputProps(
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

export function clearNativeInputState(props: { [key: string]: UIPropValue }): void {
  delete props.inputFocused;
  delete props.inputCursor;
  delete props.inputSelectionStart;
  delete props.inputSelectionEnd;
  delete props.inputViewportTopLine;
  delete props.inputViewportLeftColumn;
}

export function copyNativeInputProvenance(source: UIElement, target: UIElement): void {
  const provenance = nativeInputProvenance.get(source);
  if (provenance !== undefined) nativeInputProvenance.set(target, provenance);
}

export function appendNativeInputSelection(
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
