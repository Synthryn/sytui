import {
  SYTUI_CORE_REVISION,
  contractErrorContext,
  contractFailure,
  parseCssDeclarationsWithValues,
  type ContractError,
  type ContractErrorCode,
  type CssTypedDeclaration,
  type CssValue,
} from "../spec/index.ts";

import type {
  StyleCascadeDeclaration,
  StyleCascadeLayer,
  StyleCascadeOrigin,
} from "./style-cascade.ts";

/** Keep the snapshot adapter aligned with the cascade's hard declaration bound. */
export const MAX_INLINE_CSS_DECLARATIONS = 512;
export const MAX_INLINE_CSS_PROPERTY_BYTES = 256;

/** A serialized, JSON-only inline style snapshot. */
export type InlineCssStyleSnapshot = string;

export interface InlineCssAdapterOptions {
  readonly origin?: StyleCascadeOrigin;
  readonly layer?: StyleCascadeLayer;
  /** First source-order slot occupied by the adapted declarations. */
  readonly sourceOrder?: number;
}

/** A cascade declaration retaining both the parsed CSS value and source text. */
export interface InlineCssCascadeDeclaration extends StyleCascadeDeclaration {
  readonly value: CssValue;
  readonly parsed: CssValue;
  readonly rawProperty: string;
  readonly rawValue: string;
  readonly important: boolean;
  readonly start: number;
  readonly end: number;
  readonly valueStart: number;
  readonly valueEnd: number;
}

/** Stable source information attached to an inline CSS boundary failure. */
export interface InlineCssError extends ContractError {
  readonly path: string;
  readonly offset: number | null;
  readonly end: number | null;
  readonly message: string;
}

export type InlineCssResult<Value> =
  | Readonly<{ readonly ok: true; readonly value: Value }>
  | Readonly<{ readonly ok: false; readonly error: InlineCssError }>;

/**
 * Adapt a serialized JSON style snapshot. JSON.parse creates the only object
 * admitted below; live objects, accessors, and proxies never cross this API.
 */
export function adaptInlineCssStyleSnapshot(
  snapshot: InlineCssStyleSnapshot,
  options: InlineCssAdapterOptions = {},
): InlineCssResult<readonly InlineCssCascadeDeclaration[]> {
  const optionResult = validateOptions(options);
  if (!optionResult.ok) return optionResult;
  if (typeof snapshot !== "string")
    return failure(
      "style",
      "SYTUI_BOUNDARY_MALFORMED_VALUE",
      null,
      null,
      "a serialized JSON style snapshot",
      typeName(snapshot),
    );
  let value: unknown;
  try {
    value = JSON.parse(snapshot) as unknown;
  } catch {
    return failure(
      "style",
      "SYTUI_BOUNDARY_MALFORMED_VALUE",
      null,
      null,
      "a serialized JSON style snapshot",
      "invalid JSON",
    );
  }
  if (!isPlainRecord(value))
    return failure(
      "style",
      "SYTUI_BOUNDARY_MALFORMED_VALUE",
      null,
      null,
      "a JSON object style snapshot",
      typeName(value),
    );
  return adaptInlineCssStyleRecord(value, optionResult.value, options);
}

function adaptInlineCssStyleRecord(
  style: Readonly<Record<string, unknown>>,
  optionValue: Required<Pick<InlineCssAdapterOptions, "origin" | "layer">>,
  options: InlineCssAdapterOptions,
): InlineCssResult<readonly InlineCssCascadeDeclaration[]> {
  const keysResult = ownStringKeys(style, "style");
  if (!keysResult.ok) return keysResult;
  if (keysResult.value.length > MAX_INLINE_CSS_DECLARATIONS) {
    return failure(
      "style",
      "SYTUI_STYLE_LIMIT_EXCEEDED",
      null,
      null,
      `at most ${MAX_INLINE_CSS_DECLARATIONS} inline CSS declarations`,
      String(keysResult.value.length),
    );
  }
  const sourceOrderResult = validateSourceOrder(
    ownOption(options, "sourceOrder"),
    keysResult.value.length,
    "style",
  );
  if (!sourceOrderResult.ok) return sourceOrderResult;

  const declarations: InlineCssCascadeDeclaration[] = [];
  for (const [index, rawProperty] of keysResult.value.entries()) {
    const path = `style.${rawProperty}`;
    const propertyResult = normalizeInlineCssPropertyResult(rawProperty, path);
    if (!propertyResult.ok) return propertyResult;
    const valueDescriptor = Object.getOwnPropertyDescriptor(style, rawProperty);
    if (valueDescriptor === undefined || !("value" in valueDescriptor)) {
      return failure(
        path,
        "SYTUI_BOUNDARY_MALFORMED_VALUE",
        null,
        null,
        "a data CSS value",
        "accessor",
      );
    }
    const value = dataValue(valueDescriptor);
    if (typeof value !== "string" && (typeof value !== "number" || !Number.isFinite(value))) {
      return failure(
        path,
        "SYTUI_BOUNDARY_MALFORMED_VALUE",
        null,
        null,
        "a finite CSS string or number",
        typeName(value),
      );
    }
    const source = `${propertyResult.value}:${String(value)}`;
    const parsed = parseCssDeclarationsWithValues(source);
    if (!parsed.ok)
      return parserFailure(
        path,
        parsed.error.code,
        parsed.error.offset,
        parsed.error.end,
        parsed.error.message,
        parsed.error.expected,
        parsed.error.received,
      );
    if (parsed.value.length !== 1) {
      return failure(
        path,
        "SYTUI_STYLE_INVALID_VALUE",
        null,
        null,
        "one CSS value without declarations",
        "multiple declarations",
      );
    }
    const declaration = parsed.value[0];
    if (declaration === undefined)
      return failure(path, "SYTUI_STYLE_INVALID_VALUE", null, null, "one CSS declaration", "empty");
    const adapted = adaptDeclaration(
      declaration,
      propertyResult.value,
      sourceOrderResult.value + index,
      optionValue,
    );
    declarations.push(adapted);
  }
  return success(declarations);
}

/** Parse a declaration list (not a stylesheet) into bounded cascade inputs. */
export function adaptInlineCssDeclarationString(
  source: unknown,
  options: InlineCssAdapterOptions = {},
): InlineCssResult<readonly InlineCssCascadeDeclaration[]> {
  const optionResult = validateOptions(options);
  if (!optionResult.ok) return optionResult;
  if (typeof source !== "string") {
    return failure(
      "declarations",
      "SYTUI_BOUNDARY_MALFORMED_VALUE",
      null,
      null,
      "a CSS declaration string",
      typeName(source),
    );
  }
  const parsed = parseCssDeclarationsWithValues(source);
  if (!parsed.ok)
    return parserFailure(
      "declarations",
      parsed.error.code,
      parsed.error.offset,
      parsed.error.end,
      parsed.error.message,
      parsed.error.expected,
      parsed.error.received,
    );
  if (parsed.value.length > MAX_INLINE_CSS_DECLARATIONS) {
    return failure(
      "declarations",
      "SYTUI_STYLE_LIMIT_EXCEEDED",
      null,
      null,
      `at most ${MAX_INLINE_CSS_DECLARATIONS} inline CSS declarations`,
      String(parsed.value.length),
    );
  }
  const sourceOrderResult = validateSourceOrder(
    ownOption(options, "sourceOrder"),
    parsed.value.length,
    "declarations",
  );
  if (!sourceOrderResult.ok) return sourceOrderResult;
  const declarations: InlineCssCascadeDeclaration[] = [];
  for (const [index, declaration] of parsed.value.entries()) {
    const propertyResult = normalizeInlineCssPropertyResult(
      declaration.property,
      `declarations[${index}]`,
    );
    if (!propertyResult.ok) return propertyResult;
    declarations.push(
      adaptDeclaration(
        declaration,
        propertyResult.value,
        sourceOrderResult.value + index,
        optionResult.value,
      ),
    );
  }
  return success(declarations);
}

/** Dispatch a string or plain style object through one inline CSS boundary. */
export function adaptInlineCss(
  input: unknown,
  options: InlineCssAdapterOptions = {},
): InlineCssResult<readonly InlineCssCascadeDeclaration[]> {
  return typeof input === "string"
    ? adaptInlineCssDeclarationString(input, options)
    : failure(
        "style",
        "SYTUI_BOUNDARY_MALFORMED_VALUE",
        null,
        null,
        "a serialized JSON style snapshot or CSS declaration string",
        typeName(input),
      );
}

/** Canonicalize camel-case style keys while preserving custom-property case. */
export function normalizeInlineCssProperty(value: unknown): string {
  if (typeof value !== "string") throw new TypeError("CSS property must be a string");
  const trimmed = value.trim();
  if (trimmed.length === 0) throw new TypeError("CSS property must not be empty");
  if (trimmed.startsWith("--")) {
    if (trimmed.length === 2) throw new TypeError("CSS custom property must have a name");
    return trimmed;
  }
  const normalized = trimmed.replace(/([a-z0-9])([A-Z])/gu, "$1-$2").toLowerCase();
  return /^(?:webkit|moz|ms|o)-/u.test(normalized) ? `-${normalized}` : normalized;
}

export const adaptInlineCssDeclarations = adaptInlineCssDeclarationString;

function adaptDeclaration(
  declaration: CssTypedDeclaration,
  property: string,
  sourceOrder: number,
  options: Required<Pick<InlineCssAdapterOptions, "origin" | "layer">>,
): InlineCssCascadeDeclaration {
  return Object.freeze({
    property,
    value: declaration.parsed,
    parsed: declaration.parsed,
    rawProperty: declaration.rawProperty,
    rawValue: declaration.rawValue,
    important: declaration.important,
    start: declaration.start,
    end: declaration.end,
    valueStart: declaration.valueStart,
    valueEnd: declaration.valueEnd,
    origin: options.origin,
    layer: options.layer,
    order: sourceOrder,
    sourceOrder,
  });
}

function normalizeInlineCssPropertyResult(value: unknown, path: string): InlineCssResult<string> {
  if (typeof value !== "string")
    return failure(
      path,
      "SYTUI_BOUNDARY_MALFORMED_VALUE",
      null,
      null,
      "a CSS property name",
      typeName(value),
    );
  let property: string;
  try {
    property = normalizeInlineCssProperty(value);
  } catch {
    return failure(
      path,
      "SYTUI_STYLE_INVALID_VALUE",
      null,
      null,
      "a non-empty CSS property name",
      value,
    );
  }
  if (new TextEncoder().encode(property).byteLength > MAX_INLINE_CSS_PROPERTY_BYTES) {
    return failure(
      path,
      "SYTUI_STYLE_LIMIT_EXCEEDED",
      null,
      null,
      `a CSS property of at most ${MAX_INLINE_CSS_PROPERTY_BYTES} UTF-8 bytes`,
      property,
    );
  }
  const probe = parseCssDeclarationsWithValues(`${property}:0`);
  if (!probe.ok)
    return parserFailure(
      path,
      probe.error.code,
      probe.error.offset,
      probe.error.end,
      probe.error.message,
      probe.error.expected,
      probe.error.received,
    );
  if (probe.value.length !== 1 || probe.value[0]?.property !== property) {
    return failure(path, "SYTUI_STYLE_INVALID_VALUE", null, null, "a CSS property name", property);
  }
  return success(property);
}

function validateOptions(
  options: InlineCssAdapterOptions,
): InlineCssResult<Required<Pick<InlineCssAdapterOptions, "origin" | "layer">>> {
  try {
    return validateOptionsUnsafe(options);
  } catch {
    return failure(
      "options",
      "SYTUI_BOUNDARY_MALFORMED_VALUE",
      null,
      null,
      "an inert inline CSS options object",
      "reflection failure",
    );
  }
}

function validateOptionsUnsafe(
  options: InlineCssAdapterOptions,
): InlineCssResult<Required<Pick<InlineCssAdapterOptions, "origin" | "layer">>> {
  if (!isPlainRecord(options))
    return failure(
      "options",
      "SYTUI_BOUNDARY_MALFORMED_VALUE",
      null,
      null,
      "a plain options object",
      typeName(options),
    );
  for (const key of Reflect.ownKeys(options)) {
    if (typeof key !== "string" || !["origin", "layer", "sourceOrder"].includes(key)) {
      return failure(
        "options",
        "SYTUI_BOUNDARY_MALFORMED_VALUE",
        null,
        null,
        "supported inline CSS options",
        String(key),
      );
    }
    const descriptor = Object.getOwnPropertyDescriptor(options, key);
    if (descriptor === undefined || !("value" in descriptor))
      return failure(
        `options.${key}`,
        "SYTUI_BOUNDARY_MALFORMED_VALUE",
        null,
        null,
        "a data option",
        "accessor",
      );
  }
  const originValue = ownOption(options, "origin");
  const origin = originValue === undefined ? "inline" : originValue;
  const layerValue = ownOption(options, "layer");
  const layer = layerValue === undefined ? origin : layerValue;
  if (!isOrigin(origin))
    return failure(
      "options.origin",
      "SYTUI_BOUNDARY_MALFORMED_VALUE",
      null,
      null,
      "a supported cascade origin",
      typeName(origin),
    );
  if (!isOrigin(layer))
    return failure(
      "options.layer",
      "SYTUI_BOUNDARY_MALFORMED_VALUE",
      null,
      null,
      "a supported cascade layer",
      typeName(layer),
    );
  return success({ origin, layer });
}

function validateSourceOrder(value: unknown, count: number, path: string): InlineCssResult<number> {
  const order = value === undefined ? 0 : typeof value === "number" ? value : Number.NaN;
  if (!Number.isSafeInteger(order) || order < 0 || order + count > MAX_INLINE_CSS_DECLARATIONS) {
    return failure(
      path,
      "SYTUI_STYLE_LIMIT_EXCEEDED",
      null,
      null,
      `source order within 0..${MAX_INLINE_CSS_DECLARATIONS - count}`,
      String(order),
    );
  }
  return success(order);
}

function dataValue(descriptor: PropertyDescriptor): unknown {
  return descriptor.value;
}

function ownOption(options: InlineCssAdapterOptions, key: string): unknown {
  const descriptor = Object.getOwnPropertyDescriptor(options, key);
  if (descriptor === undefined || !("value" in descriptor)) return undefined;
  return descriptor.value;
}

function parserFailure(
  path: string,
  code: ContractErrorCode,
  offset: number,
  end: number,
  message: string,
  expected: string,
  received: string,
): InlineCssResult<never> {
  return failure(path, code, offset, end, expected, received, message);
}

function failure(
  path: string,
  code: ContractErrorCode,
  offset: number | null,
  end: number | null,
  expected: string,
  received: string,
  message = `${code}: ${expected}`,
): InlineCssResult<never> {
  const result = contractFailure({
    code,
    class: code === "SYTUI_STYLE_LIMIT_EXCEEDED" ? "resource-limit" : "invalid-input",
    operation: "boundary.parse",
    expected: [expected],
    received: [boundedText(received)],
    remedy: "repair the inline CSS input and retry",
    context: contractErrorContext({
      contractId: "sytui.core",
      contractRevision: SYTUI_CORE_REVISION,
    }),
  });
  if (result.ok) throw new Error("inline CSS failure unexpectedly succeeded");
  return Object.freeze({
    ok: false,
    error: Object.freeze({ ...result.error, path, offset, end, message }),
  });
}

function ownStringKeys(
  value: Readonly<Record<string, unknown>>,
  path: string,
): InlineCssResult<readonly string[]> {
  const keys = Reflect.ownKeys(value);
  if (keys.length > MAX_INLINE_CSS_DECLARATIONS)
    return failure(
      path,
      "SYTUI_STYLE_LIMIT_EXCEEDED",
      null,
      null,
      `at most ${MAX_INLINE_CSS_DECLARATIONS} inline CSS declarations`,
      String(keys.length),
    );
  const result: string[] = [];
  for (const key of keys) {
    if (typeof key !== "string")
      return failure(
        path,
        "SYTUI_BOUNDARY_MALFORMED_VALUE",
        null,
        null,
        "string-only CSS property keys",
        "symbol",
      );
    if (key === "__proto__" || key === "constructor" || key === "prototype")
      return failure(
        path,
        "SYTUI_BOUNDARY_MALFORMED_VALUE",
        null,
        null,
        "CSS property keys without prototype names",
        key,
      );
    result.push(key);
  }
  return success(result);
}

function isPlainRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  const prototype = Reflect.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function isOrigin(value: unknown): value is StyleCascadeOrigin {
  return (
    value === "ua" ||
    value === "theme" ||
    value === "component" ||
    value === "utility" ||
    value === "inline"
  );
}

function typeName(value: unknown): string {
  if (value === null) return "null";
  return typeof value;
}

function boundedText(value: string): string {
  return value.length > 256 ? `${value.slice(0, 253)}...` : value;
}

function success<Value>(value: Value): InlineCssResult<Value> {
  return Object.freeze({ ok: true, value });
}
