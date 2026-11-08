import type { SliceHandle, SliceMutation, SlicePropertyValue } from "@sytui/jsx";
import { MAX_PROPS, MAX_STRING_LENGTH, ReactHostError, validateText } from "../host-props.ts";
import type { DirectKind } from "./contract.ts";

type Props = Readonly<Record<string, unknown>>;

const MIN_I64 = -(1n << 63n);
const MAX_I64 = (1n << 63n) - 1n;
/** Props that never become native properties; each is handled elsewhere or belongs to the legacy path. */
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
  "key",
  "lifecycleMotion",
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
export function textOfChildren(children: unknown): string {
  if (typeof children === "string") {
    validateText(children);
    return children;
  }
  if (typeof children === "number") return String(children);
  if (!Array.isArray(children)) return "";
  let text = "";
  for (const child of children as readonly unknown[]) {
    if (typeof child === "string" || typeof child === "number") text += String(child);
  }
  validateText(text);
  return text;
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
  const value = stringOf(props.value ?? typed ?? props.defaultValue);
  return value.length === 0 ? stringOf(props.placeholder) : value;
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

function samePropertyValue(left: SlicePropertyValue, right: SlicePropertyValue): boolean {
  return left.kind === right.kind && Object.is(left.value, right.value);
}

function isReserved(kind: DirectKind, name: string): boolean {
  return NOT_PROPERTIES.has(name) || ((kind === "text" || kind === "input") && name === "text");
}

/** Scalar semantics of an input, as native snapshots read them (`host-values.ts`). */
function semanticProperties(semantics: unknown): Map<string, SlicePropertyValue> {
  const out = new Map<string, SlicePropertyValue>();
  if (typeof semantics !== "object" || semantics === null || Array.isArray(semantics)) return out;
  const record = semantics as Readonly<Record<string, unknown>>;
  const text = (source: string, name: string): void => {
    const value = record[source];
    if (typeof value === "string") out.set(name, { kind: "text", value });
  };
  text("role", "semanticRole");
  text("name", "semanticName");
  text("description", "semanticDescription");
  if (typeof record.sensitive === "boolean") {
    out.set("semanticSensitive", { kind: "bool", value: record.sensitive });
  }
  if (record.sensitive !== true) text("value", "semanticValue");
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

/** Properties emitted when a node is created. */
export function emitCreateProperties(
  handle: SliceHandle,
  kind: DirectKind,
  props: Props,
  operations: SliceMutation[],
): void {
  for (const name of Object.keys(props)) {
    if (isReserved(kind, name)) continue;
    const value = scalar(name, props[name]);
    if (value !== null) operations.push({ kind: "set-property", handle, name, value });
  }
  if (kind === "input") {
    operations.push({ kind: "set-property", handle, name: "inputFocused", value: FALSE });
    diffMaps(handle, new Map(), semanticProperties(props.semantics), operations);
  }
}

const FALSE: SlicePropertyValue = Object.freeze({ kind: "bool", value: false });

/**
 * Properties emitted for a prop change; shallow by reference, no clones.
 * Returns whether anything beyond `className` and `children` changed.
 */
export function emitUpdateProperties(
  handle: SliceHandle,
  kind: DirectKind,
  previous: Props,
  next: Props,
  operations: SliceMutation[],
): boolean {
  let changed = false;
  for (const name of Object.keys(next)) {
    if (Object.is(previous[name], next[name])) continue;
    if (name !== "className" && name !== "children") changed = true;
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
  if (kind === "input" && previous.semantics !== next.semantics) {
    diffMaps(
      handle,
      semanticProperties(previous.semantics),
      semanticProperties(next.semantics),
      operations,
    );
  }
  return changed;
}
