import {
  contractErrorContext,
  contractFailure,
  contractSuccess,
  redactedCauseMetadata,
  type ContractErrorCode,
  type ContractResult,
} from "./errors.ts";
import { markStableJson, stableJsonStats } from "./json-stable.ts";

export type JsonValue = null | boolean | number | string | readonly JsonValue[] | JsonObject;

export interface JsonObject {
  readonly [key: string]: JsonValue;
}

export interface JsonNormalizationLimits {
  readonly maxArrayLength?: number;
  readonly maxObjectEntries?: number;
  readonly maxSerializedBytes?: number;
}

const MAX_JSON_INPUT_CODE_UNITS = 16_777_216;
const MAX_JSON_DEPTH = 512;
const MAX_JSON_CONTAINER_ENTRIES = 1_048_576;
const MAX_JSON_TRAVERSAL_NODES = 1_048_576;

interface TraversalBudget {
  remainingNodes: number;
  readonly maxArrayLength: number;
  readonly maxObjectEntries: number;
  readonly maxSerializedBytes: number | null;
  remainingSerializedBytes: number | null;
  /** Shape of the container most recently normalized, read by its parent. */
  lastEntries: number;
  lastHeight: number;
}

/**
 * Error paths are rendered only when a fault is raised, so descent records a
 * parent link instead of building a string for every visited value.
 */
interface JsonPathLink {
  readonly parent: JsonPath;
  readonly segment: string | number;
  /** The segment is a literal suffix such as `.<key>`, not an object key. */
  readonly literal?: true;
}
type JsonPath = string | JsonPathLink;

function renderPath(path: JsonPath): string {
  if (typeof path === "string") return path;
  const parent = renderPath(path.parent);
  if (typeof path.segment === "number") return `${parent}[${path.segment}]`;
  return path.literal === true
    ? `${parent}${path.segment}`
    : appendObjectPath(parent, path.segment);
}

const JSON_BOUNDARY_FAULTS: WeakSet<object> = new WeakSet();

class JsonBoundaryFault extends Error {
  readonly code: ContractErrorCode;
  readonly expected: string;
  readonly received: string;
  readonly remedy: string;

  constructor(code: ContractErrorCode, expected: string, received: string, remedy: string) {
    super(expected);
    JSON_BOUNDARY_FAULTS.add(this);
    this.name = "JsonBoundaryFault";
    this.code = code;
    this.expected = expected;
    this.received = received;
    this.remedy = remedy;
  }
}

class StrictJsonParser {
  readonly #text: string;
  #index = 0;

  constructor(text: string) {
    this.#text = text;
  }

  parse(): JsonValue {
    this.#skipWhitespace();
    const value = this.#parseValue(0);
    this.#skipWhitespace();
    if (this.#index !== this.#text.length) this.#malformed("end of JSON input");
    return value;
  }

  #parseValue(depth: number): JsonValue {
    if (depth > MAX_JSON_DEPTH) return this.#limitExceeded();
    const character = this.#text.charAt(this.#index);
    if (character === '"') return this.#parseString();
    if (character === "{") return this.#parseObject(depth);
    if (character === "[") return this.#parseArray(depth);
    if (character === "t") return this.#parseLiteral("true", true);
    if (character === "f") return this.#parseLiteral("false", false);
    if (character === "n") return this.#parseLiteral("null", null);
    if (character === "-" || isDigit(character)) return this.#parseNumber();
    return this.#malformed("a JSON value");
  }

  #parseObject(depth: number): JsonObject {
    this.#index += 1;
    this.#skipWhitespace();
    const output: { [key: string]: JsonValue } = {};
    const keys = new Set<string>();
    if (this.#take("}")) return Object.freeze(output);
    while (true) {
      if (this.#text.charAt(this.#index) !== '"') this.#malformed("a quoted object key");
      const key = this.#parseString();
      if (keys.has(key)) {
        throw new JsonBoundaryFault(
          "SYTUI_BOUNDARY_DUPLICATE_KEY",
          "unique JSON object keys",
          `<duplicate-key:${key.length}>`,
          "remove the duplicate key and send one unambiguous field value",
        );
      }
      keys.add(key);
      this.#skipWhitespace();
      if (!this.#take(":")) this.#malformed("a colon after the object key");
      this.#skipWhitespace();
      const value = this.#parseValue(depth + 1);
      Object.defineProperty(output, key, {
        configurable: false,
        enumerable: true,
        value,
        writable: false,
      });
      this.#skipWhitespace();
      if (this.#take("}")) return Object.freeze(output);
      if (!this.#take(",")) this.#malformed("a comma or closing object brace");
      this.#skipWhitespace();
    }
  }

  #parseArray(depth: number): readonly JsonValue[] {
    this.#index += 1;
    this.#skipWhitespace();
    const output: JsonValue[] = [];
    if (this.#take("]")) return Object.freeze(output);
    while (true) {
      output.push(this.#parseValue(depth + 1));
      this.#skipWhitespace();
      if (this.#take("]")) return Object.freeze(output);
      if (!this.#take(",")) this.#malformed("a comma or closing array bracket");
      this.#skipWhitespace();
    }
  }

  #parseString(): string {
    this.#index += 1;
    let output = "";
    while (this.#index < this.#text.length) {
      const codeUnit = this.#text.charCodeAt(this.#index);
      if (codeUnit === 0x22) {
        this.#index += 1;
        return output;
      }
      if (codeUnit === 0x5c) {
        output += this.#parseEscape();
        continue;
      }
      if (codeUnit < 0x20) this.#malformed("escaped JSON control characters");
      if (isHighSurrogate(codeUnit)) {
        const low = this.#text.charCodeAt(this.#index + 1);
        if (!isLowSurrogate(low)) this.#invalidUnicode();
        output += this.#text.slice(this.#index, this.#index + 2);
        this.#index += 2;
        continue;
      }
      if (isLowSurrogate(codeUnit)) this.#invalidUnicode();
      output += this.#text.charAt(this.#index);
      this.#index += 1;
    }
    return this.#malformed("a closing string quote");
  }

  #parseEscape(): string {
    this.#index += 1;
    const escape = this.#text.charAt(this.#index);
    this.#index += 1;
    switch (escape) {
      case '"':
      case "/":
      case "\\":
        return escape;
      case "b":
        return "\b";
      case "f":
        return "\f";
      case "n":
        return "\n";
      case "r":
        return "\r";
      case "t":
        return "\t";
      case "u":
        return this.#parseUnicodeEscape();
      default:
        return this.#malformed("a valid JSON escape sequence");
    }
  }

  #parseUnicodeEscape(): string {
    const first = this.#parseHexCodeUnit();
    if (isLowSurrogate(first)) return this.#invalidUnicode();
    if (!isHighSurrogate(first)) return String.fromCharCode(first);
    if (this.#text.slice(this.#index, this.#index + 2) !== "\\u") return this.#invalidUnicode();
    this.#index += 2;
    const second = this.#parseHexCodeUnit();
    if (!isLowSurrogate(second)) return this.#invalidUnicode();
    return String.fromCodePoint(0x10000 + ((first - 0xd800) << 10) + (second - 0xdc00));
  }

  #parseHexCodeUnit(): number {
    const value = this.#text.slice(this.#index, this.#index + 4);
    if (!/^[0-9A-Fa-f]{4}$/.test(value)) this.#malformed("four hexadecimal Unicode digits");
    this.#index += 4;
    return Number.parseInt(value, 16);
  }

  #parseNumber(): number {
    const start = this.#index;
    this.#take("-");
    if (this.#take("0")) {
      if (isDigit(this.#text.charAt(this.#index)))
        this.#malformed("no leading zero in a JSON number");
    } else {
      if (!isNonZeroDigit(this.#text.charAt(this.#index))) this.#malformed("a JSON integer part");
      while (isDigit(this.#text.charAt(this.#index))) this.#index += 1;
    }
    if (this.#take(".")) {
      if (!isDigit(this.#text.charAt(this.#index)))
        this.#malformed("a digit after the decimal point");
      while (isDigit(this.#text.charAt(this.#index))) this.#index += 1;
    }
    const exponent = this.#text.charAt(this.#index);
    if (exponent === "e" || exponent === "E") {
      this.#index += 1;
      const sign = this.#text.charAt(this.#index);
      if (sign === "+" || sign === "-") this.#index += 1;
      if (!isDigit(this.#text.charAt(this.#index))) this.#malformed("an exponent digit");
      while (isDigit(this.#text.charAt(this.#index))) this.#index += 1;
    }
    const source = this.#text.slice(start, this.#index);
    const value = Number(source);
    const integerSource = !source.includes(".") && !/[eE]/.test(source);
    const mantissa = source.split(/[eE]/, 1)[0] ?? source;
    if (
      !Number.isFinite(value) ||
      (integerSource && !Number.isSafeInteger(value)) ||
      (value === 0 && /[1-9]/.test(mantissa))
    ) {
      throw new JsonBoundaryFault(
        "SYTUI_BOUNDARY_UNSAFE_NUMBER",
        "a finite JCS number with safe integer projection",
        `<number:${source.length}>`,
        "encode abstract 64-bit values as bounded canonical decimal strings",
      );
    }
    return value;
  }

  #parseLiteral<Value extends JsonValue>(source: string, value: Value): Value {
    if (this.#text.slice(this.#index, this.#index + source.length) !== source) {
      return this.#malformed(`the JSON literal ${source}`);
    }
    this.#index += source.length;
    return value;
  }

  #skipWhitespace(): void {
    while (/^[\t\n\r ]$/.test(this.#text.charAt(this.#index))) this.#index += 1;
  }

  #take(character: string): boolean {
    if (this.#text.charAt(this.#index) !== character) return false;
    this.#index += 1;
    return true;
  }

  #malformed(expected: string): never {
    throw new JsonBoundaryFault(
      "SYTUI_BOUNDARY_MALFORMED_JSON",
      expected,
      `<json-offset:${this.#index}>`,
      "send one complete JSON value that follows RFC 8259 syntax",
    );
  }

  #invalidUnicode(): never {
    throw new JsonBoundaryFault(
      "SYTUI_BOUNDARY_INVALID_UNICODE",
      "Unicode scalar values without unpaired surrogates",
      `<unicode-offset:${this.#index}>`,
      "replace the unpaired surrogate with a valid scalar value or U+FFFD",
    );
  }

  #limitExceeded(): never {
    throw new JsonBoundaryFault(
      "SYTUI_BOUNDARY_LIMIT_EXCEEDED",
      `JSON nesting no deeper than ${MAX_JSON_DEPTH}`,
      `<json-offset:${this.#index}>`,
      "split or flatten the candidate before retrying",
    );
  }
}

export function parseJsonStrict(
  text: string,
  limits?: JsonNormalizationLimits,
): ContractResult<JsonValue> {
  if (text.length > MAX_JSON_INPUT_CODE_UNITS) {
    return contractFailure({
      code: "SYTUI_BOUNDARY_LIMIT_EXCEEDED",
      class: "resource-limit",
      operation: "boundary.parse",
      expected: [`JSON input no longer than ${MAX_JSON_INPUT_CODE_UNITS} UTF-16 code units`],
      received: [`<string:${text.length}>`],
      remedy: "send a bounded complete candidate within the declared message profile",
      context: contractErrorContext(),
    });
  }
  try {
    const parsed = new StrictJsonParser(text).parse();
    return normalizeJsonValue(parsed, limits);
  } catch (cause: unknown) {
    if (isJsonBoundaryFault(cause)) return boundaryFailure(cause, "boundary.parse");
    return contractFailure({
      code: "SYTUI_BOUNDARY_MALFORMED_JSON",
      class: "invalid-input",
      operation: "boundary.parse",
      expected: ["valid JSON input"],
      received: ["<unrecognized-parser-failure>"],
      remedy: "send a complete validated JSON value",
      context: contractErrorContext({ cause: redactedCauseMetadata(cause) }),
    });
  }
}

export function normalizeJsonValue(
  value: unknown,
  limits: JsonNormalizationLimits = {},
): ContractResult<JsonValue> {
  const maxArrayLength = limits.maxArrayLength ?? MAX_JSON_CONTAINER_ENTRIES;
  const maxObjectEntries = limits.maxObjectEntries ?? MAX_JSON_CONTAINER_ENTRIES;
  const maxSerializedBytes = limits.maxSerializedBytes ?? null;
  try {
    return contractSuccess(
      normalizeValue(value, new WeakSet(), "$", 0, {
        remainingNodes: MAX_JSON_TRAVERSAL_NODES,
        maxArrayLength,
        maxObjectEntries,
        maxSerializedBytes,
        remainingSerializedBytes: maxSerializedBytes,
        lastEntries: 0,
        lastHeight: 0,
      }),
    );
  } catch (cause: unknown) {
    if (isJsonBoundaryFault(cause)) return boundaryFailure(cause, "schema.validate");
    return contractFailure({
      code: "SYTUI_BOUNDARY_MALFORMED_VALUE",
      class: "invalid-input",
      operation: "schema.validate",
      expected: ["an acyclic JSON value"],
      received: ["<unrecognized-value-failure>"],
      remedy: "remove executable or non-JSON values before validation",
      context: contractErrorContext({ cause: redactedCauseMetadata(cause) }),
    });
  }
}

export function serializeCanonicalJson(value: JsonValue): string {
  if (value === null || typeof value === "boolean") return JSON.stringify(value);
  if (typeof value === "number") {
    const serialized = JSON.stringify(value);
    if (serialized === undefined) throw new Error("normalized JSON number did not serialize");
    return serialized;
  }
  if (typeof value === "string") {
    const serialized = JSON.stringify(value);
    if (serialized === undefined) throw new Error("normalized JSON string did not serialize");
    return serialized;
  }
  if (isJsonArray(value)) {
    const entries: string[] = [];
    for (let index = 0; index < value.length; index += 1) {
      const child = value[index];
      if (child === undefined) throw new Error("normalized JSON array slot is missing");
      entries.push(serializeCanonicalJson(child));
    }
    return `[${entries.join(",")}]`;
  }
  const entries: string[] = [];
  for (const key of sortedUtf16Keys(value)) {
    const child = value[key];
    if (child === undefined) throw new Error("normalized JSON object field is missing");
    entries.push(`${serializeCanonicalJson(key)}:${serializeCanonicalJson(child)}`);
  }
  return `{${entries.join(",")}}`;
}

export { sha256CanonicalJson } from "./canonical-hash.ts";

function normalizeValue(
  value: unknown,
  active: WeakSet<object>,
  path: JsonPath,
  depth: number,
  budget: TraversalBudget,
): JsonValue {
  const nodesBefore = budget.remainingNodes;
  consumeTraversalBudget(budget, path);
  if (depth > MAX_JSON_DEPTH) {
    throw new JsonBoundaryFault(
      "SYTUI_BOUNDARY_LIMIT_EXCEEDED",
      `JSON value nesting no deeper than ${MAX_JSON_DEPTH}`,
      `<value-depth-at:${renderPath(path)}>`,
      "split or flatten the candidate before retrying",
    );
  }
  if (value === null) {
    consumeSerializedBytes(4, budget, path);
    return value;
  }
  if (typeof value === "boolean") {
    consumeSerializedBytes(value ? 4 : 5, budget, path);
    return value;
  }
  if (typeof value === "string") {
    consumeJsonStringBytes(value, budget, path);
    assertValidUnicode(value, path);
    return value;
  }
  if (typeof value === "number") {
    if (!Number.isFinite(value) || (Number.isInteger(value) && !Number.isSafeInteger(value))) {
      throw new JsonBoundaryFault(
        "SYTUI_BOUNDARY_UNSAFE_NUMBER",
        "a finite JCS number with safe integer projection",
        `<number-at:${renderPath(path)}>`,
        "encode abstract 64-bit values as bounded canonical decimal strings",
      );
    }
    if (budget.remainingSerializedBytes !== null) {
      const serialized = JSON.stringify(value);
      if (serialized === undefined) return malformedValue(path);
      consumeSerializedBytes(serialized.length, budget, path);
    }
    return value;
  }
  if (typeof value !== "object") return malformedValue(path);
  if (isJsonContainer(value) && reuseStableGraph(value, depth, budget)) return value;
  if (active.has(value)) {
    throw new JsonBoundaryFault(
      "SYTUI_BOUNDARY_CYCLE",
      "an acyclic JSON value",
      `<cycle-at:${renderPath(path)}>`,
      "replace object cycles with explicit decimal-string references",
    );
  }
  const arrayValue = Array.isArray(value);
  const prototype: unknown = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null && !arrayValue) {
    return malformedValue(path);
  }
  active.add(value);
  try {
    const frozen = Object.isFrozen(value);
    const shape: ContainerShape = {
      entries: 0,
      height: 0,
      identical: frozen,
      lazy: frozen && isJsonContainer(value),
    };
    const result = arrayValue
      ? normalizeArray(value, active, path, depth, budget, shape)
      : normalizeObject(value, active, path, depth, budget, shape);
    // A frozen input whose children all normalized to themselves already is the
    // normal form; returning it keeps its identity so later passes can skip it.
    const returnsInput = shape.identical && isJsonContainer(value);
    const output: JsonObject | readonly JsonValue[] | undefined = returnsInput ? value : result;
    if (output === undefined) throw new Error("normalized JSON container was not built");
    // A fresh clone is reachable only through its root, and the root is
    // registered, so nested clones need no entry of their own.
    if (returnsInput || depth === 0) {
      markStableJson(output, {
        nodes: nodesBefore - budget.remainingNodes,
        entries: shape.entries,
        height: shape.height + 1,
      });
    }
    budget.lastEntries = shape.entries;
    budget.lastHeight = shape.height + 1;
    return output;
  } finally {
    active.delete(value);
  }
}

/** An array or plain object: the only containers a normal form may hold. */
function isJsonContainer(value: object): value is JsonObject | readonly JsonValue[] {
  return Array.isArray(value) || Object.getPrototypeOf(value) === Object.prototype;
}

interface ContainerShape {
  entries: number;
  height: number;
  identical: boolean;
  /** Build the clone only when a child differs; set for frozen plain containers. */
  readonly lazy: boolean;
}

/** Reuse the verdict for a registered immutable graph when it fits this call's limits. */
function reuseStableGraph(value: object, depth: number, budget: TraversalBudget): boolean {
  const known = stableJsonStats(value);
  if (
    known === undefined ||
    budget.remainingSerializedBytes !== null ||
    known.nodes - 1 > budget.remainingNodes ||
    depth + known.height > MAX_JSON_DEPTH ||
    known.entries > budget.maxArrayLength ||
    known.entries > budget.maxObjectEntries
  ) {
    return false;
  }
  budget.remainingNodes -= known.nodes - 1;
  budget.lastEntries = known.entries;
  budget.lastHeight = known.height;
  return true;
}

function noteChild(
  shape: ContainerShape,
  input: unknown,
  output: JsonValue,
  budget: TraversalBudget,
): void {
  if (output !== input) shape.identical = false;
  if (typeof output === "object" && output !== null) {
    shape.height = Math.max(shape.height, budget.lastHeight);
    shape.entries = Math.max(shape.entries, budget.lastEntries);
  }
}

function normalizeObject(
  value: object,
  active: WeakSet<object>,
  path: JsonPath,
  depth: number,
  budget: TraversalBudget,
  shape: ContainerShape,
): JsonObject | undefined {
  const keys = Reflect.ownKeys(value);
  if (keys.length > budget.maxObjectEntries) {
    return containerLimit(path, "object", budget.maxObjectEntries);
  }
  shape.entries = keys.length;
  consumeSerializedBytes(keys.length === 0 ? 2 : keys.length * 2 + 1, budget, path);
  let output: { [key: string]: JsonValue } | undefined = shape.lazy ? undefined : {};
  for (let at = 0; at < keys.length; at += 1) {
    const key = keys[at];
    if (key === undefined) return malformedValue(path);
    if (typeof key !== "string") return malformedValue(path);
    consumeJsonStringBytes(key, budget, path);
    assertValidUnicode(key, { parent: path, segment: ".<key>", literal: true });
    const childPath: JsonPath = { parent: path, segment: key };
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (
      descriptor === undefined ||
      !descriptor.enumerable ||
      !("value" in descriptor) ||
      descriptor.get !== undefined ||
      descriptor.set !== undefined
    ) {
      return malformedValue(childPath);
    }
    const child: unknown = descriptor.value;
    const normalized = normalizeValue(child, active, childPath, depth + 1, budget);
    noteChild(shape, child, normalized, budget);
    if (output === undefined && normalized !== child) {
      // Earlier children were identical, so their input values are the output values.
      output = {};
      for (let earlier = 0; earlier < at; earlier += 1) {
        const earlierKey = keys[earlier];
        if (typeof earlierKey === "string")
          defineFrozenField(output, earlierKey, Reflect.get(value, earlierKey));
      }
    }
    if (output !== undefined) defineFrozenField(output, key, normalized);
  }
  return output === undefined ? undefined : Object.freeze(output);
}

function defineFrozenField(output: object, key: string, value: unknown): void {
  Object.defineProperty(output, key, {
    configurable: false,
    enumerable: true,
    value,
    writable: false,
  });
}

function normalizeArray(
  value: object,
  active: WeakSet<object>,
  path: JsonPath,
  depth: number,
  budget: TraversalBudget,
  shape: ContainerShape,
): readonly JsonValue[] | undefined {
  const lengthDescriptor = Object.getOwnPropertyDescriptor(value, "length");
  if (
    lengthDescriptor === undefined ||
    !("value" in lengthDescriptor) ||
    typeof lengthDescriptor.value !== "number" ||
    !Number.isSafeInteger(lengthDescriptor.value) ||
    lengthDescriptor.value < 0 ||
    lengthDescriptor.value > budget.maxArrayLength
  ) {
    return containerLimit(path, "array", budget.maxArrayLength);
  }
  const length = lengthDescriptor.value;
  shape.entries = length;
  consumeSerializedBytes(length === 0 ? 2 : length + 1, budget, path);
  const keys = Reflect.ownKeys(value);
  if (keys.length !== length + 1) return malformedValue(path);
  for (const key of keys) {
    if (key === "length") continue;
    if (typeof key !== "string" || !isCanonicalArrayIndex(key, length)) {
      return malformedValue(path);
    }
  }
  let output: JsonValue[] | undefined = shape.lazy ? undefined : [];
  if (output !== undefined) output.length = length;
  for (let index = 0; index < length; index += 1) {
    const descriptor = Object.getOwnPropertyDescriptor(value, String(index));
    const childPath: JsonPath = { parent: path, segment: index };
    if (
      descriptor === undefined ||
      !descriptor.enumerable ||
      !("value" in descriptor) ||
      descriptor.get !== undefined ||
      descriptor.set !== undefined
    ) {
      return malformedValue(childPath);
    }
    const child: unknown = descriptor.value;
    const normalized = normalizeValue(child, active, childPath, depth + 1, budget);
    noteChild(shape, child, normalized, budget);
    if (output === undefined && normalized !== child) {
      // Earlier children were identical, so their input values are the output values.
      output = [];
      output.length = length;
      for (let earlier = 0; earlier < index; earlier += 1) {
        defineFrozenField(output, String(earlier), Reflect.get(value, String(earlier)));
      }
    }
    if (output !== undefined) defineFrozenField(output, String(index), normalized);
  }
  return output === undefined ? undefined : Object.freeze(output);
}

function consumeTraversalBudget(budget: TraversalBudget, path: JsonPath): void {
  if (budget.remainingNodes <= 0) traversalLimit(path);
  budget.remainingNodes -= 1;
}

function traversalLimit(path: JsonPath): never {
  throw new JsonBoundaryFault(
    "SYTUI_BOUNDARY_LIMIT_EXCEEDED",
    `JSON traversal no larger than ${MAX_JSON_TRAVERSAL_NODES} nodes and ${MAX_JSON_CONTAINER_ENTRIES} entries per container`,
    `<value-limit-at:${renderPath(path)}>`,
    "split the candidate into bounded closed JSON values before retrying",
  );
}

function containerLimit(path: JsonPath, kind: "array" | "object", maximum: number): never {
  if (maximum === MAX_JSON_CONTAINER_ENTRIES) return traversalLimit(path);
  throw new JsonBoundaryFault(
    "SYTUI_BOUNDARY_LIMIT_EXCEEDED",
    `JSON ${kind} no larger than ${maximum} entries`,
    `<value-limit-at:${renderPath(path)}>`,
    "reduce the candidate to the declared container bound before retrying",
  );
}

function consumeSerializedBytes(count: number, budget: TraversalBudget, path: JsonPath): void {
  const remaining = budget.remainingSerializedBytes;
  if (remaining === null) return;
  if (count > remaining) return serializedSizeLimit(path, budget.maxSerializedBytes);
  budget.remainingSerializedBytes = remaining - count;
}

function consumeJsonStringBytes(value: string, budget: TraversalBudget, path: JsonPath): void {
  const remaining = budget.remainingSerializedBytes;
  if (remaining === null) return;
  let bytes = 2;
  if (bytes > remaining) return serializedSizeLimit(path, budget.maxSerializedBytes);
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code === 0x22 || code === 0x5c) bytes += 2;
    else if (code < 0x20) {
      bytes +=
        code === 0x08 || code === 0x09 || code === 0x0a || code === 0x0c || code === 0x0d ? 2 : 6;
    } else if (code <= 0x7f) bytes += 1;
    else if (code <= 0x7ff) bytes += 2;
    else if (
      code >= 0xd800 &&
      code <= 0xdbff &&
      value.charCodeAt(index + 1) >= 0xdc00 &&
      value.charCodeAt(index + 1) <= 0xdfff
    ) {
      bytes += 4;
      index += 1;
    } else bytes += 3;
    if (bytes > remaining) return serializedSizeLimit(path, budget.maxSerializedBytes);
  }
  budget.remainingSerializedBytes = remaining - bytes;
}

function serializedSizeLimit(path: JsonPath, maximum: number | null): never {
  if (maximum === null) return traversalLimit(path);
  throw new JsonBoundaryFault(
    "SYTUI_BOUNDARY_LIMIT_EXCEEDED",
    `serialized JSON no larger than ${maximum} UTF-8 bytes`,
    `<value-limit-at:${renderPath(path)}>`,
    "reduce the complete candidate to the declared byte bound before retrying",
  );
}

function isCanonicalArrayIndex(key: string, length: number): boolean {
  if (!/^(0|[1-9][0-9]*)$/u.test(key)) return false;
  const index = Number(key);
  return Number.isSafeInteger(index) && index >= 0 && index < length && String(index) === key;
}

function appendObjectPath(path: string, key: string): string {
  if (/^[A-Za-z_][A-Za-z0-9_-]{0,63}$/u.test(key)) return `${path}.${key}`;
  return `${path}[<key:length=${key.length}>]`;
}

function malformedValue(path: JsonPath): never {
  throw new JsonBoundaryFault(
    "SYTUI_BOUNDARY_MALFORMED_VALUE",
    "JSON null, boolean, number, string, array, or plain object values",
    `<non-json-at:${renderPath(path)}>`,
    "project the boundary value to closed JSON data before validation",
  );
}

function assertValidUnicode(value: string, path: JsonPath): void {
  if (!/[\ud800-\udfff]/u.test(value)) return;
  for (let index = 0; index < value.length; index += 1) {
    const codeUnit = value.charCodeAt(index);
    if (isHighSurrogate(codeUnit)) {
      if (!isLowSurrogate(value.charCodeAt(index + 1))) {
        throw invalidUnicodeValue(path);
      }
      index += 1;
    } else if (isLowSurrogate(codeUnit)) {
      throw invalidUnicodeValue(path);
    }
  }
}

function invalidUnicodeValue(path: JsonPath): JsonBoundaryFault {
  return new JsonBoundaryFault(
    "SYTUI_BOUNDARY_INVALID_UNICODE",
    "Unicode scalar values without unpaired surrogates",
    `<invalid-unicode-at:${renderPath(path)}>`,
    "replace the unpaired surrogate with a valid scalar value or U+FFFD",
  );
}

function boundaryFailure(
  fault: JsonBoundaryFault,
  operation: "boundary.parse" | "schema.validate",
): ContractResult<never> {
  return contractFailure({
    code: fault.code,
    class: fault.code === "SYTUI_BOUNDARY_LIMIT_EXCEEDED" ? "resource-limit" : "invalid-input",
    operation,
    expected: [fault.expected],
    received: [fault.received],
    remedy: fault.remedy,
    context: contractErrorContext(),
  });
}

function isJsonBoundaryFault(value: unknown): value is JsonBoundaryFault {
  return isWeakKey(value) && JSON_BOUNDARY_FAULTS.has(value);
}

function isWeakKey(value: unknown): value is object {
  return (typeof value === "object" && value !== null) || typeof value === "function";
}

function compareUtf16(left: string, right: string): number {
  if (left < right) return -1;
  if (left > right) return 1;
  return 0;
}

function sortedUtf16Keys(value: JsonObject): readonly string[] {
  const sorted: string[] = [];
  for (const key of Object.keys(value)) {
    let index = 0;
    while (index < sorted.length && compareUtf16(sorted[index] ?? "", key) < 0) index += 1;
    sorted.splice(index, 0, key);
  }
  return sorted;
}

function isDigit(value: string): boolean {
  return value >= "0" && value <= "9";
}

function isNonZeroDigit(value: string): boolean {
  return value >= "1" && value <= "9";
}

function isHighSurrogate(value: number): boolean {
  return value >= 0xd800 && value <= 0xdbff;
}

function isLowSurrogate(value: number): boolean {
  return value >= 0xdc00 && value <= 0xdfff;
}

function isJsonArray(value: JsonValue): value is readonly JsonValue[] {
  return Array.isArray(value);
}
