export const SLICE_MUTATION_MAGIC = [83, 89, 84, 77] as const;
export const SLICE_MUTATION_HEADER_BYTES = 10;
export const SLICE_PROTOCOL_REVISION = Object.freeze({ major: 0, minor: 2 });
export const SLICE_MAX_BATCH_BYTES = 1_048_576;
export const SLICE_MAX_RECORDS = 4_096;
export const SLICE_MAX_TEXT_BYTES = 65_536;
export const SLICE_MAX_BYTES = SLICE_MAX_TEXT_BYTES;
export const SLICE_MUTATION_TAGS = Object.freeze([
  1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 16, 17,
] as const);

export const SLICE_MAX_STYLE_PARAMETER_SLOTS = 64;
export const SLICE_MAX_STYLE_PARAMETER_VALUE_BYTES = 4_096;
export const SLICE_STYLE_PARAMETER_VALUE_TAGS = Object.freeze({
  bool: 0,
  integer: 1,
  fixedPoint: 2,
  fraction: 3,
  length: 4,
  color: 5,
  semanticColor: 6,
  text: 7,
  bytes: 8,
  enum: 9,
} as const);

const MAX_U64 = (1n << 64n) - 1n;
const U64_BYTES = 8;
const HANDLE_BYTES = 24;

export type SliceRevision = Readonly<{ readonly major: number; readonly minor: number }>;

export interface SliceHandle {
  readonly session: bigint;
  readonly node: bigint;
  readonly generation: bigint;
}

export type SlicePropertyValue =
  | Readonly<{ readonly kind: "bool"; readonly value: boolean }>
  | Readonly<{ readonly kind: "integer"; readonly value: bigint }>
  | Readonly<{ readonly kind: "text"; readonly value: string }>
  | Readonly<{ readonly kind: "bytes"; readonly value: Uint8Array }>;

export interface SliceStyleParameterId {
  readonly program: bigint;
  readonly slotOwner: bigint;
  readonly slotGeneration: number;
  readonly slotIndex: number;
}

export type SliceStyleParameterLength =
  | Readonly<{ readonly kind: "auto" }>
  | Readonly<{ readonly kind: "fixed"; readonly value: number }>
  | Readonly<{ readonly kind: "percent"; readonly value: number }>
  | Readonly<{ readonly kind: "flex"; readonly grow: number; readonly shrink: number }>;

export type SliceStyleParameterValue =
  | Readonly<{ readonly kind: "bool"; readonly value: boolean }>
  | Readonly<{ readonly kind: "integer"; readonly value: bigint }>
  | Readonly<{ readonly kind: "fixed-point"; readonly raw: bigint; readonly scale: number }>
  | Readonly<{
      readonly kind: "fraction";
      readonly numerator: bigint;
      readonly denominator: bigint;
    }>
  | Readonly<{ readonly kind: "length"; readonly value: SliceStyleParameterLength }>
  | Readonly<{
      readonly kind: "color";
      readonly red: number;
      readonly green: number;
      readonly blue: number;
      readonly alpha: number;
    }>
  | Readonly<{ readonly kind: "semantic-color"; readonly value: "terminal-default" | string }>
  | Readonly<{ readonly kind: "text"; readonly value: string }>
  | Readonly<{ readonly kind: "bytes"; readonly value: Uint8Array }>
  | Readonly<{ readonly kind: "enum"; readonly value: string }>;

export type SliceMutation =
  | Readonly<{ readonly kind: "create-root"; readonly handle: SliceHandle }>
  | Readonly<{
      readonly kind: "create-view";
      readonly handle: SliceHandle;
      readonly parent: SliceHandle;
    }>
  | Readonly<{
      readonly kind: "create-text";
      readonly handle: SliceHandle;
      readonly parent: SliceHandle;
      readonly text: string;
    }>
  | Readonly<{ readonly kind: "set-text"; readonly handle: SliceHandle; readonly text: string }>
  | Readonly<{ readonly kind: "append"; readonly parent: SliceHandle; readonly child: SliceHandle }>
  | Readonly<{
      readonly kind: "callback-token";
      readonly handle: SliceHandle;
      readonly token: bigint;
    }>
  | Readonly<{ readonly kind: "remove"; readonly parent: SliceHandle; readonly child: SliceHandle }>
  | Readonly<{ readonly kind: "delete"; readonly handle: SliceHandle }>
  | Readonly<{
      readonly kind: "insert-before";
      readonly parent: SliceHandle;
      readonly child: SliceHandle;
      readonly before: SliceHandle;
    }>
  | Readonly<{
      readonly kind: "set-property";
      readonly handle: SliceHandle;
      readonly name: string;
      readonly value: SlicePropertyValue;
    }>
  | Readonly<{
      readonly kind: "remove-property";
      readonly handle: SliceHandle;
      readonly name: string;
    }>
  | Readonly<{
      readonly kind: "set-style";
      readonly handle: SliceHandle;
      readonly name: string;
      readonly value: SlicePropertyValue;
    }>
  | Readonly<{ readonly kind: "remove-style"; readonly handle: SliceHandle; readonly name: string }>
  | Readonly<{
      readonly kind: "insert-text";
      readonly handle: SliceHandle;
      readonly offset: number;
      readonly text: string;
    }>
  | Readonly<{
      readonly kind: "delete-text";
      readonly handle: SliceHandle;
      readonly offset: number;
      readonly length: number;
    }>
  | Readonly<{
      readonly kind: "set-style-parameter";
      readonly parameter: SliceStyleParameterId;
      readonly value: SliceStyleParameterValue;
    }>
  | Readonly<{ readonly kind: "commit"; readonly transaction: bigint }>;

export interface SliceMutationBatch {
  readonly revision: SliceRevision;
  readonly operations: readonly SliceMutation[];
}

export type SliceMutationErrorCode =
  | "batch-limit"
  | "commit-invalid"
  | "invalid-identifier"
  | "invalid-magic"
  | "invalid-operation"
  | "invalid-value"
  | "invalid-revision"
  | "invalid-text"
  | "truncated"
  | "trailing-bytes";

export class SliceMutationError extends Error {
  readonly code: SliceMutationErrorCode;

  constructor(code: SliceMutationErrorCode, message: string) {
    super(`${code}: ${message}`);
    this.name = "SliceMutationError";
    this.code = code;
  }
}

const textEncoder = new TextEncoder();
const textDecoder = new TextDecoder("utf-8", { fatal: true });

export function encodeSliceMutationBatch(batch: SliceMutationBatch): Uint8Array {
  validateBatch(batch);
  const chunks: Uint8Array[] = [];
  let total = SLICE_MUTATION_HEADER_BYTES;
  for (const operation of batch.operations) {
    const chunk = encodeOperation(operation);
    total += chunk.byteLength;
    if (total > SLICE_MAX_BATCH_BYTES) {
      throw new SliceMutationError("batch-limit", "encoded mutation batch exceeds its byte limit");
    }
    chunks.push(chunk);
  }

  const encoded = new Uint8Array(total);
  encoded.set(SLICE_MUTATION_MAGIC, 0);
  const view = new DataView(encoded.buffer, encoded.byteOffset, encoded.byteLength);
  view.setUint16(4, batch.revision.major, true);
  view.setUint16(6, batch.revision.minor, true);
  view.setUint16(8, batch.operations.length, true);
  let offset = SLICE_MUTATION_HEADER_BYTES;
  for (const chunk of chunks) {
    encoded.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return encoded;
}

export function decodeSliceMutationBatch(encoded: Uint8Array): SliceMutationBatch {
  if (encoded.byteLength > SLICE_MAX_BATCH_BYTES) {
    throw new SliceMutationError("batch-limit", "encoded mutation batch exceeds its byte limit");
  }
  if (encoded.byteLength < SLICE_MUTATION_HEADER_BYTES) {
    throw new SliceMutationError("truncated", "mutation header is incomplete");
  }
  for (let index = 0; index < SLICE_MUTATION_MAGIC.length; index += 1) {
    if (encoded[index] !== SLICE_MUTATION_MAGIC[index]) {
      throw new SliceMutationError("invalid-magic", "mutation header magic is invalid");
    }
  }

  const view = new DataView(encoded.buffer, encoded.byteOffset, encoded.byteLength);
  const revision = Object.freeze({
    major: view.getUint16(4, true),
    minor: view.getUint16(6, true),
  });
  validateRevision(revision);
  const count = view.getUint16(8, true);
  if (count === 0 || count > SLICE_MAX_RECORDS) {
    throw new SliceMutationError("commit-invalid", "mutation batch record count is invalid");
  }

  const operations: SliceMutation[] = [];
  let offset = SLICE_MUTATION_HEADER_BYTES;
  for (let index = 0; index < count; index += 1) {
    const decoded = decodeOperation(view, offset);
    operations.push(decoded.operation);
    offset = decoded.offset;
  }
  if (offset !== encoded.byteLength) {
    throw new SliceMutationError("trailing-bytes", "mutation batch has trailing bytes");
  }
  const batch = Object.freeze({ revision, operations: Object.freeze(operations) });
  validateBatch(batch);
  return batch;
}

function validateBatch(batch: SliceMutationBatch): void {
  validateRevision(batch.revision);
  if (batch.operations.length === 0 || batch.operations.length > SLICE_MAX_RECORDS) {
    throw new SliceMutationError(
      "commit-invalid",
      "mutation batch must contain bounded operations",
    );
  }
  let commits = 0;
  let textBytes = 0;
  for (const [index, operation] of batch.operations.entries()) {
    textBytes += operationTextBytes(operation);
    if (textBytes > SLICE_MAX_TEXT_BYTES) {
      throw new SliceMutationError("batch-limit", "mutation text exceeds its aggregate byte limit");
    }
    if (operation.kind === "commit") {
      commits += 1;
      if (index !== batch.operations.length - 1) {
        throw new SliceMutationError("commit-invalid", "commit must be the final operation");
      }
      assertU64(operation.transaction, "transaction");
      continue;
    }
    switch (operation.kind) {
      case "create-root":
        validateHandle(operation.handle);
        break;
      case "create-view":
        validateHandle(operation.handle);
        validateHandle(operation.parent);
        break;
      case "create-text":
        validateHandle(operation.handle);
        validateHandle(operation.parent);
        encodeText(operation.text);
        break;
      case "set-text":
        validateHandle(operation.handle);
        encodeText(operation.text);
        break;
      case "append":
        validateHandle(operation.parent);
        validateHandle(operation.child);
        rejectSame(operation.parent, operation.child, "append");
        break;
      case "callback-token":
        validateHandle(operation.handle);
        assertU64(operation.token, "callback token");
        break;
      case "remove":
        validateHandle(operation.parent);
        validateHandle(operation.child);
        rejectSame(operation.parent, operation.child, "remove");
        break;
      case "delete":
        validateHandle(operation.handle);
        break;
      case "insert-before":
        validateHandle(operation.parent);
        validateHandle(operation.child);
        validateHandle(operation.before);
        if (
          sameHandle(operation.parent, operation.child) ||
          sameHandle(operation.parent, operation.before) ||
          sameHandle(operation.child, operation.before)
        ) {
          throw new SliceMutationError(
            "invalid-operation",
            "insert-before handles must be distinct",
          );
        }
        break;
      case "set-property":
      case "set-style":
        validateHandle(operation.handle);
        validateName(operation.name);
        validatePropertyValue(operation.value);
        break;
      case "remove-property":
      case "remove-style":
        validateHandle(operation.handle);
        validateName(operation.name);
        break;
      case "insert-text":
        validateHandle(operation.handle);
        assertU32(operation.offset, "text offset");
        if (encodeText(operation.text).byteLength === 0) {
          throw new SliceMutationError("invalid-operation", "insert-text must not be empty");
        }
        break;
      case "delete-text":
        validateHandle(operation.handle);
        assertU32(operation.offset, "text offset");
        assertU32(operation.length, "text length");
        if (operation.length === 0) {
          throw new SliceMutationError("invalid-operation", "delete-text length must be non-zero");
        }
        break;
      case "set-style-parameter":
        validateStyleParameterId(operation.parameter);
        validateStyleParameterValue(operation.value);
        break;
      default:
        throw new SliceMutationError("invalid-operation", "mutation operation kind is unknown");
    }
  }
  if (commits !== 1) {
    throw new SliceMutationError("commit-invalid", "mutation batch must contain one final commit");
  }
}

function operationTextBytes(operation: SliceMutation): number {
  switch (operation.kind) {
    case "create-text":
    case "set-text":
    case "insert-text":
      return encodeText(operation.text).byteLength;
    case "set-property":
    case "set-style":
      return encodeText(operation.name).byteLength + propertyValueTextBytes(operation.value);
    case "remove-property":
    case "remove-style":
      return encodeText(operation.name).byteLength;
    case "set-style-parameter":
      return styleParameterValueTextBytes(operation.value);
    case "append":
    case "callback-token":
    case "commit":
    case "create-root":
    case "create-view":
    case "delete":
    case "delete-text":
    case "insert-before":
    case "remove":
      return 0;
  }
}

function propertyValueTextBytes(value: SlicePropertyValue): number {
  switch (value.kind) {
    case "text":
      return encodeText(value.value).byteLength;
    case "bytes":
      validatePropertyValue(value);
      return value.value.byteLength;
    case "bool":
    case "integer":
      return 0;
    default:
      throw new SliceMutationError("invalid-value", "property value kind is unknown");
  }
}

function styleParameterValueTextBytes(value: SliceStyleParameterValue): number {
  validateStyleParameterValue(value);
  switch (value.kind) {
    case "semantic-color":
      return value.value === "terminal-default" ? 0 : encodeText(value.value).byteLength;
    case "text":
    case "enum":
      return encodeText(value.value).byteLength;
    case "bytes":
      return value.value.byteLength;
    case "bool":
    case "integer":
    case "fixed-point":
    case "fraction":
    case "length":
    case "color":
      return 0;
  }
}

function validateRevision(revision: SliceRevision): void {
  if (
    !Number.isInteger(revision.major) ||
    !Number.isInteger(revision.minor) ||
    revision.major < 0 ||
    revision.major > 65_535 ||
    revision.minor < 0 ||
    revision.minor > 65_535 ||
    revision.major !== SLICE_PROTOCOL_REVISION.major ||
    revision.minor > SLICE_PROTOCOL_REVISION.minor
  ) {
    throw new SliceMutationError("invalid-revision", "mutation protocol revision is unsupported");
  }
}

function validateHandle(handle: SliceHandle): void {
  assertU64(handle.session, "session");
  assertU64(handle.node, "node");
  assertU64(handle.generation, "generation");
}

function sameHandle(left: SliceHandle, right: SliceHandle): boolean {
  return (
    left.session === right.session &&
    left.node === right.node &&
    left.generation === right.generation
  );
}

function rejectSame(left: SliceHandle, right: SliceHandle, operation: string): void {
  if (sameHandle(left, right)) {
    throw new SliceMutationError("invalid-operation", `${operation} handles must be distinct`);
  }
}

function validateName(name: string): void {
  if (encodeText(name).byteLength === 0) {
    throw new SliceMutationError("invalid-operation", "property and style names must not be empty");
  }
}

function validatePropertyValue(value: SlicePropertyValue): void {
  switch (value.kind) {
    case "bool":
      if (typeof value.value !== "boolean") {
        throw new SliceMutationError("invalid-value", "boolean property value is malformed");
      }
      return;
    case "integer":
      if (
        typeof value.value !== "bigint" ||
        value.value < -(1n << 63n) ||
        value.value > (1n << 63n) - 1n
      ) {
        throw new SliceMutationError("invalid-value", "integer property value is outside int64");
      }
      return;
    case "text":
      encodeText(value.value);
      return;
    case "bytes":
      if (!(value.value instanceof Uint8Array) || value.value.byteLength > SLICE_MAX_BYTES) {
        throw new SliceMutationError("batch-limit", "byte property value exceeds its byte limit");
      }
      return;
    default:
      throw new SliceMutationError("invalid-value", "property value kind is unknown");
  }
}

function validateStyleParameterId(parameter: SliceStyleParameterId): void {
  assertU64(parameter.program, "style program");
  assertU64(parameter.slotOwner, "style slot owner");
  assertU32(parameter.slotGeneration, "style slot generation");
  assertU32(parameter.slotIndex, "style slot index");
  if (parameter.slotIndex >= SLICE_MAX_STYLE_PARAMETER_SLOTS) {
    throw new SliceMutationError(
      "batch-limit",
      "style parameter slot index exceeds its bound",
    );
  }
}

function validateStyleParameterValue(value: SliceStyleParameterValue): void {
  switch (value.kind) {
    case "bool":
      if (typeof value.value !== "boolean") {
        throw new SliceMutationError("invalid-value", "style parameter boolean is malformed");
      }
      return;
    case "integer":
      if (
        typeof value.value !== "bigint" ||
        value.value < -(1n << 63n) ||
        value.value > (1n << 63n) - 1n
      ) {
        throw new SliceMutationError("invalid-value", "style parameter integer is outside int64");
      }
      return;
    case "fixed-point":
      if (
        typeof value.raw !== "bigint" ||
        value.raw < -(1n << 63n) ||
        value.raw > (1n << 63n) - 1n ||
        !Number.isInteger(value.scale) ||
        value.scale < 0 ||
        value.scale > 255
      ) {
        throw new SliceMutationError("invalid-value", "style parameter fixed-point is malformed");
      }
      return;
    case "fraction":
      if (
        typeof value.numerator !== "bigint" ||
        value.numerator < -(1n << 63n) ||
        value.numerator > (1n << 63n) - 1n ||
        typeof value.denominator !== "bigint" ||
        value.denominator <= 0n ||
        value.denominator > MAX_U64
      ) {
        throw new SliceMutationError("invalid-value", "style parameter fraction is malformed");
      }
      return;
    case "length":
      validateStyleParameterLength(value.value);
      return;
    case "color":
      for (const channel of [value.red, value.green, value.blue, value.alpha]) {
        if (!Number.isInteger(channel) || channel < 0 || channel > 255) {
          throw new SliceMutationError("invalid-value", "style parameter color is malformed");
        }
      }
      return;
    case "semantic-color":
      if (value.value !== "terminal-default") encodeStyleParameterText(value.value);
      return;
    case "text":
    case "enum":
      encodeStyleParameterText(value.value);
      return;
    case "bytes":
      if (
        !(value.value instanceof Uint8Array) ||
        value.value.byteLength > SLICE_MAX_STYLE_PARAMETER_VALUE_BYTES
      ) {
        throw new SliceMutationError("batch-limit", "style parameter bytes exceed their bound");
      }
      return;
    default:
      throw new SliceMutationError("invalid-value", "style parameter value kind is unknown");
  }
}

function validateStyleParameterLength(value: SliceStyleParameterLength): void {
  switch (value.kind) {
    case "auto":
      return;
    case "fixed":
      assertStyleParameterLength(value.value, 32_768, "fixed length");
      return;
    case "percent":
      assertStyleParameterLength(value.value, 100_000, "percentage length");
      return;
    case "flex":
      assertStyleParameterLength(value.grow, 1_000_000, "flex grow");
      assertStyleParameterLength(value.shrink, 1_000_000, "flex shrink");
      return;
    default:
      throw new SliceMutationError("invalid-value", "style parameter length kind is unknown");
  }
}

function assertStyleParameterLength(value: number, maximum: number, label: string): void {
  if (!Number.isSafeInteger(value) || value < 0 || value > maximum) {
    throw new SliceMutationError("invalid-value", `style parameter ${label} is outside its bound`);
  }
}

function encodeStyleParameterText(value: string): Uint8Array {
  const text = encodeText(value);
  if (text.byteLength === 0 || text.byteLength > SLICE_MAX_STYLE_PARAMETER_VALUE_BYTES) {
    throw new SliceMutationError("batch-limit", "style parameter text exceeds its bound");
  }
  return text;
}

function assertU64(value: bigint, label: string): void {
  if (typeof value !== "bigint" || value <= 0n || value > MAX_U64) {
    throw new SliceMutationError("invalid-identifier", `${label} must be a non-zero uint64`);
  }
}

function assertU32(value: number, label: string): void {
  if (!Number.isSafeInteger(value) || value < 0 || value > 0xffff_ffff) {
    throw new SliceMutationError("invalid-value", `${label} must be a uint32`);
  }
}

function encodeText(text: string): Uint8Array {
  if (typeof text !== "string") {
    throw new SliceMutationError("invalid-text", "text must be a string");
  }
  const bytes = textEncoder.encode(text);
  if (bytes.byteLength > SLICE_MAX_TEXT_BYTES) {
    throw new SliceMutationError("batch-limit", "text exceeds its byte limit");
  }
  return bytes;
}

function encodeOperation(operation: SliceMutation): Uint8Array {
  switch (operation.kind) {
    case "create-root": {
      const bytes = new Uint8Array(1 + HANDLE_BYTES);
      bytes[0] = 1;
      writeHandle(bytes, 1, operation.handle);
      return bytes;
    }
    case "create-view": {
      const bytes = new Uint8Array(1 + HANDLE_BYTES * 2);
      bytes[0] = 2;
      writeHandle(bytes, 1, operation.handle);
      writeHandle(bytes, 1 + HANDLE_BYTES, operation.parent);
      return bytes;
    }
    case "create-text": {
      const text = encodeText(operation.text);
      const bytes = new Uint8Array(1 + HANDLE_BYTES * 2 + 4 + text.byteLength);
      bytes[0] = 3;
      writeHandle(bytes, 1, operation.handle);
      writeHandle(bytes, 1 + HANDLE_BYTES, operation.parent);
      new DataView(bytes.buffer).setUint32(1 + HANDLE_BYTES * 2, text.byteLength, true);
      bytes.set(text, 1 + HANDLE_BYTES * 2 + 4);
      return bytes;
    }
    case "set-text": {
      const text = encodeText(operation.text);
      const bytes = new Uint8Array(1 + HANDLE_BYTES + 4 + text.byteLength);
      bytes[0] = 4;
      writeHandle(bytes, 1, operation.handle);
      new DataView(bytes.buffer).setUint32(1 + HANDLE_BYTES, text.byteLength, true);
      bytes.set(text, 1 + HANDLE_BYTES + 4);
      return bytes;
    }
    case "append": {
      const bytes = new Uint8Array(1 + HANDLE_BYTES * 2);
      bytes[0] = 5;
      writeHandle(bytes, 1, operation.parent);
      writeHandle(bytes, 1 + HANDLE_BYTES, operation.child);
      return bytes;
    }
    case "callback-token": {
      const bytes = new Uint8Array(1 + HANDLE_BYTES + U64_BYTES);
      bytes[0] = 6;
      writeHandle(bytes, 1, operation.handle);
      writeU64(bytes, 1 + HANDLE_BYTES, operation.token);
      return bytes;
    }
    case "remove":
    case "delete":
    case "insert-before":
      return encodeRelationshipOperation(operation);
    case "set-property":
    case "set-style":
    case "remove-property":
    case "remove-style":
      return encodePropertyOperation(operation);
    case "insert-text":
    case "delete-text":
      return encodeTextOperation(operation);
    case "set-style-parameter":
      return encodeStyleParameterOperation(operation);
    case "commit": {
      const bytes = new Uint8Array(1 + U64_BYTES);
      bytes[0] = 7;
      writeU64(bytes, 1, operation.transaction);
      return bytes;
    }
    default:
      throw new SliceMutationError("invalid-operation", "mutation operation kind is unknown");
  }
}

function encodeRelationshipOperation(
  operation: Extract<SliceMutation, { readonly kind: "remove" | "delete" | "insert-before" }>,
): Uint8Array {
  const handleCount = operation.kind === "insert-before" ? 3 : operation.kind === "remove" ? 2 : 1;
  const bytes = new Uint8Array(1 + HANDLE_BYTES * handleCount);
  bytes[0] = operation.kind === "remove" ? 8 : operation.kind === "delete" ? 9 : 10;
  writeHandle(bytes, 1, operation.kind === "delete" ? operation.handle : operation.parent);
  if (operation.kind !== "delete") writeHandle(bytes, 1 + HANDLE_BYTES, operation.child);
  if (operation.kind === "insert-before") {
    writeHandle(bytes, 1 + HANDLE_BYTES * 2, operation.before);
  }
  return bytes;
}

function encodePropertyOperation(
  operation: Extract<
    SliceMutation,
    { readonly kind: "set-property" | "set-style" | "remove-property" | "remove-style" }
  >,
): Uint8Array {
  const name = encodeText(operation.name);
  const value = "value" in operation ? encodePropertyValue(operation.value) : new Uint8Array();
  const bytes = new Uint8Array(1 + HANDLE_BYTES + 4 + name.byteLength + value.byteLength);
  const tag =
    operation.kind === "set-property"
      ? 11
      : operation.kind === "remove-property"
        ? 12
        : operation.kind === "set-style"
          ? 13
          : 14;
  bytes[0] = tag;
  writeHandle(bytes, 1, operation.handle);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  view.setUint32(1 + HANDLE_BYTES, name.byteLength, true);
  bytes.set(name, 1 + HANDLE_BYTES + 4);
  bytes.set(value, 1 + HANDLE_BYTES + 4 + name.byteLength);
  return bytes;
}

function encodeTextOperation(
  operation: Extract<SliceMutation, { readonly kind: "insert-text" | "delete-text" }>,
): Uint8Array {
  if (operation.kind === "delete-text") {
    const bytes = new Uint8Array(1 + HANDLE_BYTES + 8);
    bytes[0] = 16;
    writeHandle(bytes, 1, operation.handle);
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    view.setUint32(1 + HANDLE_BYTES, operation.offset, true);
    view.setUint32(1 + HANDLE_BYTES + 4, operation.length, true);
    return bytes;
  }
  const text = encodeText(operation.text);
  const bytes = new Uint8Array(1 + HANDLE_BYTES + 8 + text.byteLength);
  bytes[0] = 15;
  writeHandle(bytes, 1, operation.handle);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  view.setUint32(1 + HANDLE_BYTES, operation.offset, true);
  view.setUint32(1 + HANDLE_BYTES + 4, text.byteLength, true);
  bytes.set(text, 1 + HANDLE_BYTES + 8);
  return bytes;
}

function encodeStyleParameterOperation(
  operation: Extract<SliceMutation, { readonly kind: "set-style-parameter" }>,
): Uint8Array {
  validateStyleParameterId(operation.parameter);
  validateStyleParameterValue(operation.value);
  const value = encodeStyleParameterValue(operation.value);
  const bytes = new Uint8Array(1 + U64_BYTES + U64_BYTES + 4 + 4 + value.byteLength);
  bytes[0] = 17;
  writeU64(bytes, 1, operation.parameter.program);
  writeU64(bytes, 1 + U64_BYTES, operation.parameter.slotOwner);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  view.setUint32(1 + U64_BYTES * 2, operation.parameter.slotGeneration, true);
  view.setUint32(1 + U64_BYTES * 2 + 4, operation.parameter.slotIndex, true);
  bytes.set(value, 1 + U64_BYTES * 2 + 8);
  return bytes;
}

function encodePropertyValue(value: SlicePropertyValue): Uint8Array {
  validatePropertyValue(value);
  switch (value.kind) {
    case "bool":
      return Uint8Array.from([0, value.value ? 1 : 0]);
    case "integer": {
      const bytes = new Uint8Array(1 + 8);
      bytes[0] = 1;
      new DataView(bytes.buffer).setBigInt64(1, value.value, true);
      return bytes;
    }
    case "text": {
      const text = encodeText(value.value);
      const bytes = new Uint8Array(1 + 4 + text.byteLength);
      bytes[0] = 2;
      new DataView(bytes.buffer).setUint32(1, text.byteLength, true);
      bytes.set(text, 5);
      return bytes;
    }
    case "bytes": {
      const bytes = new Uint8Array(1 + 4 + value.value.byteLength);
      bytes[0] = 3;
      new DataView(bytes.buffer).setUint32(1, value.value.byteLength, true);
      bytes.set(value.value, 5);
      return bytes;
    }
    default:
      throw new SliceMutationError("invalid-value", "property value kind is unknown");
  }
}

function encodeStyleParameterValue(value: SliceStyleParameterValue): Uint8Array {
  validateStyleParameterValue(value);
  switch (value.kind) {
    case "bool":
      return Uint8Array.from([0, value.value ? 1 : 0]);
    case "integer": {
      const bytes = new Uint8Array(1 + 8);
      bytes[0] = 1;
      new DataView(bytes.buffer).setBigInt64(1, value.value, true);
      return bytes;
    }
    case "fixed-point": {
      const bytes = new Uint8Array(1 + 8 + 1);
      bytes[0] = 2;
      const view = new DataView(bytes.buffer);
      view.setBigInt64(1, value.raw, true);
      view.setUint8(9, value.scale);
      return bytes;
    }
    case "fraction": {
      const bytes = new Uint8Array(1 + 8 + 8);
      bytes[0] = 3;
      const view = new DataView(bytes.buffer);
      view.setBigInt64(1, value.numerator, true);
      view.setBigUint64(9, value.denominator, true);
      return bytes;
    }
    case "length": {
      const length = value.value;
      const payload =
        length.kind === "auto"
          ? new Uint8Array([0])
          : length.kind === "fixed"
            ? lengthBytes(1, length.value)
            : length.kind === "percent"
              ? lengthBytes(2, length.value)
              : lengthFlexBytes(length.grow, length.shrink);
      return Uint8Array.from([4, ...payload]);
    }
    case "color":
      return Uint8Array.from([5, value.red, value.green, value.blue, value.alpha]);
    case "semantic-color":
      if (value.value === "terminal-default") return Uint8Array.from([6, 0]);
      return Uint8Array.from([6, 1, ...textBytes(value.value)]);
    case "text":
      return Uint8Array.from([7, ...textBytes(value.value)]);
    case "bytes": {
      const bytes = new Uint8Array(1 + 4 + value.value.byteLength);
      bytes[0] = 8;
      new DataView(bytes.buffer).setUint32(1, value.value.byteLength, true);
      bytes.set(value.value, 5);
      return bytes;
    }
    case "enum":
      return Uint8Array.from([9, ...textBytes(value.value)]);
    default:
      throw new SliceMutationError("invalid-value", "style parameter value kind is unknown");
  }
}

function lengthBytes(kind: number, value: number): Uint8Array {
  const bytes = new Uint8Array(1 + 4);
  bytes[0] = kind;
  new DataView(bytes.buffer).setUint32(1, value, true);
  return bytes;
}

function lengthFlexBytes(grow: number, shrink: number): Uint8Array {
  const bytes = new Uint8Array(1 + 4 + 4);
  bytes[0] = 3;
  const view = new DataView(bytes.buffer);
  view.setUint32(1, grow, true);
  view.setUint32(5, shrink, true);
  return bytes;
}

function textBytes(value: string): Uint8Array {
  const bytes = encodeStyleParameterText(value);
  const output = new Uint8Array(4 + bytes.byteLength);
  new DataView(output.buffer).setUint32(0, bytes.byteLength, true);
  output.set(bytes, 4);
  return output;
}

function writeHandle(bytes: Uint8Array, offset: number, handle: SliceHandle): void {
  writeU64(bytes, offset, handle.session);
  writeU64(bytes, offset + U64_BYTES, handle.node);
  writeU64(bytes, offset + U64_BYTES * 2, handle.generation);
}

function writeU64(bytes: Uint8Array, offset: number, value: bigint): void {
  assertU64(value, "identifier");
  new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).setBigUint64(offset, value, true);
}

function decodeOperation(
  view: DataView,
  offset: number,
): { readonly operation: SliceMutation; readonly offset: number } {
  const tag = readU8(view, offset);
  const payloadOffset = offset + 1;
  switch (tag) {
    case 1:
      return {
        operation: { kind: "create-root", handle: readHandle(view, payloadOffset) },
        offset: payloadOffset + HANDLE_BYTES,
      };
    case 2:
      return {
        operation: {
          kind: "create-view",
          handle: readHandle(view, payloadOffset),
          parent: readHandle(view, payloadOffset + HANDLE_BYTES),
        },
        offset: payloadOffset + HANDLE_BYTES * 2,
      };
    case 3: {
      const handle = readHandle(view, payloadOffset);
      const parent = readHandle(view, payloadOffset + HANDLE_BYTES);
      const textOffset = payloadOffset + HANDLE_BYTES * 2;
      const text = readText(view, textOffset);
      return {
        operation: { kind: "create-text", handle, parent, text: text.value },
        offset: text.offset,
      };
    }
    case 4: {
      const handle = readHandle(view, payloadOffset);
      const text = readText(view, payloadOffset + HANDLE_BYTES);
      return { operation: { kind: "set-text", handle, text: text.value }, offset: text.offset };
    }
    case 5:
      return {
        operation: {
          kind: "append",
          parent: readHandle(view, payloadOffset),
          child: readHandle(view, payloadOffset + HANDLE_BYTES),
        },
        offset: payloadOffset + HANDLE_BYTES * 2,
      };
    case 6:
      return {
        operation: {
          kind: "callback-token",
          handle: readHandle(view, payloadOffset),
          token: readU64(view, payloadOffset + HANDLE_BYTES),
        },
        offset: payloadOffset + HANDLE_BYTES + U64_BYTES,
      };
    case 7:
      return {
        operation: { kind: "commit", transaction: readU64(view, payloadOffset) },
        offset: payloadOffset + U64_BYTES,
      };
    case 17: {
      const parameter = readStyleParameterId(view, payloadOffset);
      const value = readStyleParameterValue(view, payloadOffset + U64_BYTES * 2 + 8);
      return {
        operation: { kind: "set-style-parameter", parameter: parameter.value, value: value.value },
        offset: value.offset,
      };
    }
    default:
      if (tag >= 8 && tag <= 16) return decodeExtendedOperation(view, payloadOffset, tag);
      throw new SliceMutationError("invalid-operation", `mutation operation tag ${tag} is unknown`);
  }
}

function decodeExtendedOperation(
  view: DataView,
  payloadOffset: number,
  tag: number,
): { readonly operation: SliceMutation; readonly offset: number } {
  if (tag === 8) {
    return {
      operation: {
        kind: "remove",
        parent: readHandle(view, payloadOffset),
        child: readHandle(view, payloadOffset + HANDLE_BYTES),
      },
      offset: payloadOffset + HANDLE_BYTES * 2,
    };
  }
  if (tag === 9) {
    return {
      operation: { kind: "delete", handle: readHandle(view, payloadOffset) },
      offset: payloadOffset + HANDLE_BYTES,
    };
  }
  if (tag === 10) {
    return {
      operation: {
        kind: "insert-before",
        parent: readHandle(view, payloadOffset),
        child: readHandle(view, payloadOffset + HANDLE_BYTES),
        before: readHandle(view, payloadOffset + HANDLE_BYTES * 2),
      },
      offset: payloadOffset + HANDLE_BYTES * 3,
    };
  }
  if (tag === 11 || tag === 13) {
    const handle = readHandle(view, payloadOffset);
    const name = readText(view, payloadOffset + HANDLE_BYTES);
    const value = readPropertyValue(view, name.offset);
    return {
      operation: {
        kind: tag === 11 ? "set-property" : "set-style",
        handle,
        name: name.value,
        value: value.value,
      },
      offset: value.offset,
    };
  }
  if (tag === 12 || tag === 14) {
    const handle = readHandle(view, payloadOffset);
    const name = readText(view, payloadOffset + HANDLE_BYTES);
    return {
      operation: {
        kind: tag === 12 ? "remove-property" : "remove-style",
        handle,
        name: name.value,
      },
      offset: name.offset,
    };
  }
  if (tag === 15) {
    const handle = readHandle(view, payloadOffset);
    const operationOffset = readU32(view, payloadOffset + HANDLE_BYTES);
    const text = readText(view, payloadOffset + HANDLE_BYTES + 4);
    return {
      operation: { kind: "insert-text", handle, offset: operationOffset, text: text.value },
      offset: text.offset,
    };
  }
  return {
    operation: {
      kind: "delete-text",
      handle: readHandle(view, payloadOffset),
      offset: readU32(view, payloadOffset + HANDLE_BYTES),
      length: readU32(view, payloadOffset + HANDLE_BYTES + 4),
    },
    offset: payloadOffset + HANDLE_BYTES + 8,
  };
}

function readPropertyValue(
  view: DataView,
  offset: number,
): { readonly value: SlicePropertyValue; readonly offset: number } {
  const kind = readU8(view, offset);
  switch (kind) {
    case 0: {
      const boolean = readU8(view, offset + 1);
      if (boolean !== 0 && boolean !== 1) {
        throw new SliceMutationError("invalid-value", "boolean property value is malformed");
      }
      return { value: { kind: "bool", value: boolean === 1 }, offset: offset + 2 };
    }
    case 1:
      return {
        value: { kind: "integer", value: readI64(view, offset + 1) },
        offset: offset + 1 + 8,
      };
    case 2: {
      const text = readText(view, offset + 1);
      return { value: { kind: "text", value: text.value }, offset: text.offset };
    }
    case 3: {
      const length = readU32(view, offset + 1);
      if (length > SLICE_MAX_BYTES) {
        throw new SliceMutationError("batch-limit", "byte property value exceeds its byte limit");
      }
      const payloadOffset = offset + 1 + 4;
      ensureAvailable(view, payloadOffset, length);
      const payload = new Uint8Array(view.buffer, view.byteOffset + payloadOffset, length).slice();
      return { value: { kind: "bytes", value: payload }, offset: payloadOffset + length };
    }
    default:
      throw new SliceMutationError("invalid-value", `property value kind ${kind} is unknown`);
  }
}

function readStyleParameterId(
  view: DataView,
  offset: number,
): { readonly value: SliceStyleParameterId; readonly offset: number } {
  const program = readU64(view, offset);
  const slotOwner = readU64(view, offset + U64_BYTES);
  const slotGeneration = readU32(view, offset + U64_BYTES * 2);
  const slotIndex = readU32(view, offset + U64_BYTES * 2 + 4);
  const parameter = { program, slotOwner, slotGeneration, slotIndex };
  validateStyleParameterId(parameter);
  return { value: parameter, offset: offset + U64_BYTES * 2 + 8 };
}

function readStyleParameterValue(
  view: DataView,
  offset: number,
): { readonly value: SliceStyleParameterValue; readonly offset: number } {
  const tag = readU8(view, offset);
  if (tag === 0) {
    const value = readU8(view, offset + 1);
    if (value > 1) throw new SliceMutationError("invalid-value", "style parameter boolean is malformed");
    return { value: { kind: "bool", value: value === 1 }, offset: offset + 2 };
  }
  if (tag === 1) {
    return { value: { kind: "integer", value: readI64(view, offset + 1) }, offset: offset + 9 };
  }
  if (tag === 2) {
    return {
      value: {
        kind: "fixed-point",
        raw: readI64(view, offset + 1),
        scale: readU8(view, offset + 9),
      },
      offset: offset + 10,
    };
  }
  if (tag === 3) {
    const denominator = readU64(view, offset + 9);
    if (denominator === 0n) {
      throw new SliceMutationError("invalid-value", "style parameter denominator must be non-zero");
    }
    return {
      value: { kind: "fraction", numerator: readI64(view, offset + 1), denominator },
      offset: offset + 17,
    };
  }
  if (tag === 4) {
    const kind = readU8(view, offset + 1);
    if (kind === 0) return { value: { kind: "length", value: { kind: "auto" } }, offset: offset + 2 };
    if (kind === 1) {
      return {
        value: { kind: "length", value: { kind: "fixed", value: readU32(view, offset + 2) } },
        offset: offset + 6,
      };
    }
    if (kind === 2) {
      return {
        value: { kind: "length", value: { kind: "percent", value: readU32(view, offset + 2) } },
        offset: offset + 6,
      };
    }
    if (kind === 3) {
      return {
        value: {
          kind: "length",
          value: {
            kind: "flex",
            grow: readU32(view, offset + 2),
            shrink: readU32(view, offset + 6),
          },
        },
        offset: offset + 10,
      };
    }
    throw new SliceMutationError("invalid-value", "style parameter length kind is unknown");
  }
  if (tag === 5) {
    return {
      value: {
        kind: "color",
        red: readU8(view, offset + 1),
        green: readU8(view, offset + 2),
        blue: readU8(view, offset + 3),
        alpha: readU8(view, offset + 4),
      },
      offset: offset + 5,
    };
  }
  if (tag === 6) {
    const kind = readU8(view, offset + 1);
    if (kind === 0) {
      return { value: { kind: "semantic-color", value: "terminal-default" }, offset: offset + 2 };
    }
    if (kind === 1) {
      const text = readStyleParameterText(view, offset + 2);
      return { value: { kind: "semantic-color", value: text.value }, offset: text.offset };
    }
    throw new SliceMutationError("invalid-value", "style parameter semantic color kind is unknown");
  }
  if (tag === 7 || tag === 9) {
    const text = readStyleParameterText(view, offset + 1);
    return {
      value: { kind: tag === 7 ? "text" : "enum", value: text.value },
      offset: text.offset,
    };
  }
  if (tag === 8) {
    const length = readU32(view, offset + 1);
    if (length > SLICE_MAX_STYLE_PARAMETER_VALUE_BYTES) {
      throw new SliceMutationError("batch-limit", "style parameter bytes exceed their bound");
    }
    const payloadOffset = offset + 5;
    ensureAvailable(view, payloadOffset, length);
    const payload = new Uint8Array(view.buffer, view.byteOffset + payloadOffset, length).slice();
    return { value: { kind: "bytes", value: payload }, offset: payloadOffset + length };
  }
  throw new SliceMutationError("invalid-value", `style parameter value tag ${tag} is unknown`);
}

function readStyleParameterText(
  view: DataView,
  offset: number,
): { readonly value: string; readonly offset: number } {
  const text = readText(view, offset);
  if (
    text.value.length === 0 ||
    textEncoder.encode(text.value).byteLength > SLICE_MAX_STYLE_PARAMETER_VALUE_BYTES
  ) {
    throw new SliceMutationError("batch-limit", "style parameter text exceeds its bound");
  }
  return text;
}

function readHandle(view: DataView, offset: number): SliceHandle {
  return {
    session: readU64(view, offset),
    node: readU64(view, offset + U64_BYTES),
    generation: readU64(view, offset + U64_BYTES * 2),
  };
}

function readU8(view: DataView, offset: number): number {
  ensureAvailable(view, offset, 1);
  return view.getUint8(offset);
}

function readU32(view: DataView, offset: number): number {
  ensureAvailable(view, offset, 4);
  return view.getUint32(offset, true);
}

function readU64(view: DataView, offset: number): bigint {
  ensureAvailable(view, offset, U64_BYTES);
  const value = view.getBigUint64(offset, true);
  assertU64(value, "identifier");
  return value;
}

function readI64(view: DataView, offset: number): bigint {
  ensureAvailable(view, offset, U64_BYTES);
  return view.getBigInt64(offset, true);
}

function readText(
  view: DataView,
  offset: number,
): { readonly value: string; readonly offset: number } {
  const length = readU32(view, offset);
  if (length > SLICE_MAX_TEXT_BYTES) {
    throw new SliceMutationError("batch-limit", "text exceeds its byte limit");
  }
  const textOffset = offset + 4;
  ensureAvailable(view, textOffset, length);
  try {
    const value = textDecoder.decode(
      new Uint8Array(view.buffer, view.byteOffset + textOffset, length),
    );
    return { value, offset: textOffset + length };
  } catch (error: unknown) {
    throw new SliceMutationError(
      "invalid-text",
      error instanceof Error ? "text is not valid UTF-8" : "text cannot be decoded",
    );
  }
}

function ensureAvailable(view: DataView, offset: number, length: number): void {
  if (offset < 0 || length < 0 || offset > view.byteLength - length) {
    throw new SliceMutationError("truncated", "mutation operation is truncated");
  }
}
