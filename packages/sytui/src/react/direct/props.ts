import type { SliceHandle, SliceMutation, SlicePropertyValue } from "../../jsx/index.ts";
import {
  MAX_PROPS,
  MAX_STRING_LENGTH,
  ReactHostError,
  shownText,
  validateText,
} from "../host-props.ts";
import { graphemeCount } from "../../runtime/graphemes.ts";
import type { DirectKind } from "./contract.ts";

type Props = Readonly<Record<string, unknown>>;

const MIN_I64 = -(1n << 63n);
const MAX_I64 = (1n << 63n) - 1n;
/** Props that never become native properties; each is handled elsewhere or belongs to the host path. */
const NOT_PROPERTIES = new Set([
  "bindings",
  "children",
  "className",
  "documentGeneration",
  "documentLineEnd",
  "documentLineStart",
  "documentRevision",
  "documentTotalLines",
  "documentViewport",
  "defaultValue",
  "id",
  "inputMask",
  "key",
  "lifecycleMotion",
  "maxLength",
  "rawInterrupt",
  "rawPaste",
  "ref",
  "responsive",
  "selection",
  "semantics",
  "style",
  "viewport",
]);

export function checkPropCount(props: Props): void {
  let count = 0;
  for (const name in props) {
    if (Object.hasOwn(props, name) && (count += 1) > MAX_PROPS) {
      throw new ReactHostError("element property count exceeds the limit");
    }
  }
}

/** The native text of a `text` element: string/number children, or a flat array of them. */
export function textOfChildren(children: unknown, cut: (message: string) => void): string {
  if (typeof children === "string") return shownText(children, cut);
  if (typeof children === "number") return String(children);
  if (!Array.isArray(children)) return "";
  let text = "";
  for (const child of children as readonly unknown[]) {
    if (typeof child === "string" || typeof child === "number") text += String(child);
  }
  return shownText(text, cut);
}

/** React creates no child fibers for these children, so the host element owns the text. */
export function isTextContent(children: unknown): boolean {
  if (children === undefined || children === null) return true;
  if (typeof children === "string" || typeof children === "number") return true;
  if (typeof children === "boolean") return true;
  return (
    Array.isArray(children) &&
    (children as readonly unknown[]).every(
      (child) =>
        child === null ||
        child === undefined ||
        typeof child === "string" ||
        typeof child === "number" ||
        typeof child === "boolean",
    )
  );
}

/**
 * The native text of an `input`: its value, or the placeholder while empty. An uncontrolled
 * input (no `value`) shows `typed` once the host edited it, else `defaultValue`.
 */
export function inputText(props: Props, typed?: string): string {
  const value = inputValue(props, typed);
  return value.length === 0 ? stringOf(props.placeholder) : value;
}

/** The UTF-8 length of the first `units` UTF-16 units of `text`, cut at a whole character. */
export function utf8Offset(text: string, units: number): number {
  let bytes = 0;
  for (let at = 0; at < units && at < text.length;) {
    const point = text.codePointAt(at) ?? 0;
    const size = point > 0xffff ? 2 : 1;
    if (at + size > units) break;
    bytes += point < 0x80 ? 1 : point < 0x800 ? 2 : point < 0x10000 ? 3 : 4;
    at += size;
  }
  return bytes;
}

/** The text of an `input` the caret offsets index: the value, not the placeholder. */
export function inputValue(props: Props, typed?: string): string {
  return stringOf(props.value ?? typed ?? props.defaultValue);
}

/**
 * The most text an input holds, in bytes of UTF-8. Every painted text is kept four times over
 * (shown, read aloud, copied, searched) inside one frame's text budget, so a single field may
 * only take a share of it.
 */
export const DIRECT_INPUT_MAX_BYTES = 16_384;

/** The most bullets a masked input draws: at three bytes each they take the share of a full input. */
const MAX_SHOWN_BULLETS = Math.floor(DIRECT_INPUT_MAX_BYTES / 3);

/** What an ASCII and any other terminal draw for each character of a hidden value. */
export type MaskGlyph = "*" | "\u2022";

/**
 * The props of an `input` as everything past the input itself reads them. The value of a masked one
 * is replaced here, before the native tree, so no text, selection, dump or frame can hold it: only
 * the editing controller, `onChange` and the application's own props do.
 */
export function shownInputProps(props: Props, typed: string | undefined, glyph: MaskGlyph): Props {
  if (props.inputMask !== true) return props;
  const clear = inputValue(props, typed);
  // Refused as the value of any other input is: these checks see only what is shown.
  validateText(clear);
  if (!clear.isWellFormed()) throw new ReactHostError("input value contains malformed UTF-16");
  const value = glyph.repeat(Math.min(graphemeCount(clear), MAX_SHOWN_BULLETS));
  return { ...props, value, defaultValue: undefined };
}

/**
 * How many characters of a masked value of `count` stand before the first bullet drawn. A longer
 * value than is drawn shows the part its view, scrolled to `leftColumn`, looks at.
 */
export function bulletsBefore(count: number, leftColumn: number): number {
  return Math.min(leftColumn, Math.max(0, count - MAX_SHOWN_BULLETS));
}

/**
 * Where the first `units` UTF-16 units of a masked `value` end in the UTF-8 of what is shown for
 * it, which starts behind its first `before` characters.
 */
export function maskedOffset(
  value: string,
  units: number,
  before: number,
  glyph: MaskGlyph,
): number {
  const bullets = Math.max(0, graphemeCount(value, units) - before);
  return Math.min(bullets, MAX_SHOWN_BULLETS) * Buffer.byteLength(glyph);
}

function stringOf(value: unknown): string {
  if (value === undefined || value === null) return "";
  if (typeof value !== "string") throw new ReactHostError("input value must be text");
  validateText(value);
  return value;
}

export function idKey(value: unknown): string | null {
  return typeof value === "string" || typeof value === "number" || typeof value === "bigint"
    ? String(value)
    : null;
}

export function classNameOf(props: Props): string {
  const value = props.className;
  if (value === undefined || value === null) return "";
  if (typeof value !== "string") throw new ReactHostError("className must be text");
  if (value.length > MAX_STRING_LENGTH) throw new ReactHostError("text exceeds the adapter limit");
  return value;
}

// React DOM's numeric exceptions, including SVG presentation properties.
const UNITLESS = new Set(
  (
    "animationIterationCount aspectRatio borderImageOutset borderImageSlice borderImageWidth " +
    "boxFlex boxFlexGroup boxOrdinalGroup columnCount columns flex flexGrow flexPositive flexShrink " +
    "flexNegative flexOrder gridArea gridRow gridRowEnd gridRowSpan gridRowStart gridColumn " +
    "gridColumnEnd gridColumnSpan gridColumnStart fontWeight lineClamp lineHeight opacity order " +
    "orphans scale tabSize widows zIndex zoom fillOpacity floodOpacity stopOpacity strokeDasharray " +
    "strokeDashoffset strokeMiterlimit strokeOpacity strokeWidth"
  ).split(" "),
);

/** Canonical declaration data, not CSS text: values cannot inject additional declarations. */
export function inlineStyleOf(props: Props): string {
  const style = props.style;
  if (style === undefined || style === null) return "";
  if (typeof style !== "object" || Array.isArray(style)) {
    throw new ReactHostError("style must be an object");
  }
  const record = style as Props;
  checkPropCount(record);
  const declarations: { property: string; value: string }[] = [];
  for (const [name, value] of Object.entries(record)) {
    if (value === undefined || value === null || typeof value === "boolean" || value === "")
      continue;
    const custom = name.startsWith("--");
    if (!/^(?:--|[A-Za-z])[A-Za-z0-9_-]*$/u.test(name)) {
      throw new ReactHostError("style property must be a CSS identifier");
    }
    if (typeof value !== "string" && (typeof value !== "number" || !Number.isFinite(value))) {
      throw new ReactHostError(`style property ${name} must be text or a finite number`);
    }
    const base = name.replace(/^(?:Webkit|Moz|ms|O)(?=[A-Z])/u, "");
    const unitless = UNITLESS.has(
      base === name ? name : base.charAt(0).toLowerCase() + base.slice(1),
    );
    const text =
      typeof value === "number" && value !== 0 && !custom && !unitless
        ? `${value}px`
        : String(value).trim();
    validateText(text);
    const property = custom
      ? name
      : name.replace(/[A-Z]/gu, (letter) => `-${letter.toLowerCase()}`).replace(/^ms-/u, "-ms-");
    declarations.push({ property, value: text });
  }
  const source = declarations.length === 0 ? "" : JSON.stringify(declarations);
  validateText(source);
  return source;
}

function scalar(name: string, value: unknown): SlicePropertyValue | null {
  if (value === undefined || value === null || typeof value === "function") return null;
  if (typeof value === "boolean") return { kind: "bool", value };
  if (typeof value === "string") {
    validateText(value);
    return { kind: "text", value };
  }
  if (value instanceof Uint8Array) return { kind: "bytes", value };
  let integer: bigint | null = null;
  if (typeof value === "bigint") integer = value;
  else if (typeof value === "number") {
    if (!Number.isSafeInteger(value)) {
      throw new ReactHostError(`property ${name} must be a safe integer`);
    }
    integer = BigInt(value);
  }
  if (integer === null) {
    throw new ReactHostError(`property ${name} must be null, boolean, integer, text, or bytes`);
  }
  if (integer < MIN_I64 || integer > MAX_I64) {
    throw new ReactHostError(`property ${name} is outside int64`);
  }
  return { kind: "integer", value: integer };
}

export function samePropertyValue(left: SlicePropertyValue, right: SlicePropertyValue): boolean {
  return left.kind === right.kind && Object.is(left.value, right.value);
}

/** Props that are not sent as properties under their own name. */
export function isReserved(kind: DirectKind, name: string): boolean {
  return NOT_PROPERTIES.has(name) || ((kind === "text" || kind === "input") && name === "text");
}

/** Scalar semantics of an input, as native snapshots read them. */
function semanticProperties(
  { semantics, inputMask, ...props }: Props,
  typed: string | undefined,
): Map<string, SlicePropertyValue> {
  const out = new Map<string, SlicePropertyValue>([
    ["semanticRole", { kind: "text", value: "textbox" }],
  ]);
  // Not even its bullets are the value a screen reader is given.
  const masked = inputMask === true;
  if (masked) out.set("semanticSensitive", { kind: "bool", value: true });
  const shown = masked ? "" : inputValue(props, typed);
  if (shown !== "") out.set("semanticValue", { kind: "text", value: shown });
  if (typeof semantics !== "object" || semantics === null || Array.isArray(semantics)) return out;
  const record = semantics as Readonly<Record<string, unknown>>;
  const text = (source: string, name: string): void => {
    const value = record[source];
    if (typeof value === "string") out.set(name, { kind: "text", value });
  };
  text("role", "semanticRole");
  text("name", "semanticName");
  text("description", "semanticDescription");
  if (typeof record.sensitive === "boolean" && !masked) {
    out.set("semanticSensitive", { kind: "bool", value: record.sensitive });
  }
  if (record.sensitive === true) out.delete("semanticValue");
  else if (!masked) text("value", "semanticValue");
  const state = record.state;
  if (typeof state === "object" && state !== null && !Array.isArray(state)) {
    for (const [source, name] of [
      ["checked", "semanticChecked"],
      ["disabled", "semanticDisabled"],
      ["expanded", "semanticExpanded"],
      ["selected", "semanticSelected"],
    ] as const) {
      const value = (state as Readonly<Record<string, unknown>>)[source];
      if (typeof value === "boolean") out.set(name, { kind: "bool", value });
    }
  }
  return out;
}

function diffMaps(
  handle: SliceHandle,
  previous: ReadonlyMap<string, SlicePropertyValue>,
  next: ReadonlyMap<string, SlicePropertyValue>,
  operations: SliceMutation[],
): void {
  for (const [name, value] of next) {
    const before = previous.get(name);
    if (before === undefined || !samePropertyValue(before, value)) {
      operations.push({ kind: "set-property", handle, name, value });
    }
  }
  for (const name of previous.keys()) {
    if (!next.has(name)) operations.push({ kind: "remove-property", handle, name });
  }
}

/** Whether a press lands on the element; a press there starts no text selection. */
function takesPress(props: Props): boolean {
  return (
    typeof props.onPress === "function" ||
    typeof props.onPressStart === "function" ||
    typeof props.onPressEnd === "function"
  );
}

/**
 * Emits what the host typed into an input without a `value` prop, which showed `before`. Both props
 * are the shown ones: a masked input has a `value` there.
 */
export function emitTypedValue(
  handle: SliceHandle,
  previous: Props,
  next: Props,
  before: string | undefined,
  typed: string,
  operations: SliceMutation[],
): void {
  diffMaps(
    handle,
    semanticProperties(previous, before),
    semanticProperties(next, typed),
    operations,
  );
  const value = scalar("value", next.value);
  if (value !== null && previous.value !== next.value) {
    operations.push({ kind: "set-property", handle, name: "value", value });
  }
}

/** Properties emitted when a node is created. */
export function emitCreateProperties(
  handle: SliceHandle,
  kind: DirectKind,
  props: Props,
  operations: SliceMutation[],
  typed?: string,
): void {
  for (const name of Object.keys(props)) {
    if (isReserved(kind, name)) continue;
    const value = scalar(name, props[name]);
    if (value !== null) operations.push({ kind: "set-property", handle, name, value });
  }
  if (takesPress(props))
    operations.push({ kind: "set-property", handle, name: "actionable", value: TRUE });
  // The native layout takes a retained root out of flow only with this property.
  if (kind === "overlay")
    operations.push({ kind: "set-property", handle, name: "overlay", value: TRUE });
  if (kind === "input") {
    operations.push({ kind: "set-property", handle, name: "inputFocused", value: FALSE });
    // Layout sizes a text area by its own default width from the first frame, bound or not.
    if (props.multiline === true) {
      operations.push({ kind: "set-property", handle, name: "inputWrap", value: TRUE });
    }
    diffMaps(handle, new Map(), semanticProperties(props, typed), operations);
  }
}

const FALSE: SlicePropertyValue = Object.freeze({ kind: "bool", value: false });
export const TRUE: SlicePropertyValue = Object.freeze({ kind: "bool", value: true });

/**
 * Properties emitted for a prop change; shallow by reference, no clones.
 * Returns whether anything the interaction graph publishes may differ: a prop other than
 * `className` and `children` changed. A handler replaced by another handler does not count:
 * handlers are read from the props when an event runs, and only their presence is published.
 */
export function emitUpdateProperties(
  handle: SliceHandle,
  kind: DirectKind,
  previous: Props,
  next: Props,
  operations: SliceMutation[],
  typed?: string,
): boolean {
  let changed = false;
  for (const name of Object.keys(next)) {
    if (Object.is(previous[name], next[name])) continue;
    const handlerSwap = typeof previous[name] === "function" && typeof next[name] === "function";
    if (name !== "className" && name !== "children" && !handlerSwap) changed = true;
    if (isReserved(kind, name)) continue;
    const value = scalar(name, next[name]);
    const before = scalar(name, previous[name]);
    if (value === null) {
      if (before !== null) operations.push({ kind: "remove-property", handle, name });
    } else if (before === null || !samePropertyValue(before, value)) {
      operations.push({ kind: "set-property", handle, name, value });
    }
  }
  for (const name of Object.keys(previous)) {
    if (Object.hasOwn(next, name)) continue;
    if (name !== "className" && name !== "children") changed = true;
    if (isReserved(kind, name)) continue;
    if (scalar(name, previous[name]) !== null) {
      operations.push({ kind: "remove-property", handle, name });
    }
  }
  if (takesPress(previous) !== takesPress(next)) {
    operations.push(
      takesPress(next)
        ? { kind: "set-property", handle, name: "actionable", value: TRUE }
        : { kind: "remove-property", handle, name: "actionable" },
    );
  }
  if (
    kind === "input" &&
    (previous.semantics !== next.semantics ||
      previous.inputMask !== next.inputMask ||
      previous.value !== next.value ||
      previous.defaultValue !== next.defaultValue)
  ) {
    diffMaps(
      handle,
      semanticProperties(previous, typed),
      semanticProperties(next, typed),
      operations,
    );
  }
  return changed;
}
