import {
  encodeAuthoringOperation,
  readAuthoringOperation,
  requireAuthoringRevision,
} from "./style-authoring-slice.ts";
import { SliceMutationError } from "./mutation-slice-error.ts";
import {
  NATIVE_WIRE_LIMITS,
  NATIVE_WIRE_MUTATION_MAGIC,
  NATIVE_WIRE_MUTATION_TAGS,
  NATIVE_WIRE_MUTATION_TAG_VALUES,
  NATIVE_WIRE_PROTOCOL_REVISION,
} from "@sytui/spec";
import {
  customPaintTextBytes,
  encodeCustomPaintNode,
  type SliceCustomPaintNodeValue,
  type SliceRevision,
} from "./custom-paint-slice.ts";
import { readCustomPaintNode } from "./custom-paint-slice-decode.ts";
import { validateMutationOperation } from "./mutation-validation.ts";
import {
  assertU64,
  readHandle,
  writeHandle,
  writeU64,
  readText as readBoundedText,
  readU32,
  readU64,
  readU8,
} from "./slice-io.ts";

import {
  encodePropertyValue,
  propertyValueMediaBytes,
  propertyValueTextBytes,
  readPropertyValue,
  type SlicePropertyValue,
} from "./mutation-value-slice.ts";
import {
  encodeStyleParameterOperation,
  readStyleParameterId,
  readStyleParameterValue,
  styleParameterValueTextBytes,
  type SliceStyleParameterId,
  type SliceStyleParameterValue,
} from "./style-parameter-slice.ts";

export { SliceMutationError } from "./mutation-slice-error.ts";
export {
  SLICE_MAX_STYLE_PARAMETER_SLOTS,
  SLICE_MAX_STYLE_PARAMETER_VALUE_BYTES,
  SLICE_STYLE_PARAMETER_VALUE_TAGS,
} from "./style-parameter-slice.ts";
export type {
  SliceStyleParameterId,
  SliceStyleParameterLength,
  SliceStyleParameterValue,
} from "./style-parameter-slice.ts";
export type { SlicePropertyValue } from "./mutation-value-slice.ts";
export {
  SLICE_MAX_CUSTOM_PAINT_DIMENSION,
  SLICE_MAX_CUSTOM_PAINT_ID_BYTES,
  SLICE_MAX_CUSTOM_PAINT_PATH_COMMANDS,
  SLICE_MAX_CUSTOM_PAINT_SEMANTIC_BYTES,
  SLICE_MAX_CUSTOM_PAINT_TEXT_BYTES,
} from "./custom-paint-slice.ts";
export type {
  SliceCustomPaintCellFallback,
  SliceCustomPaintColor,
  SliceCustomPaintFallback,
  SliceCustomPaintNodeValue,
  SliceCustomPaintPathCommand,
  SliceCustomPaintPayload,
  SliceCustomPaintPoint,
  SliceCustomPaintRect,
  SliceCustomPaintSemanticRole,
  SliceCustomPaintSemantics,
  SliceRevision,
} from "./custom-paint-slice.ts";

export const SLICE_MUTATION_MAGIC = NATIVE_WIRE_MUTATION_MAGIC;
export const SLICE_MUTATION_HEADER_BYTES = 10;
export const SLICE_PROTOCOL_REVISION = NATIVE_WIRE_PROTOCOL_REVISION;
export const SLICE_MAX_BATCH_BYTES = NATIVE_WIRE_LIMITS.maxBatchBytes;
export const SLICE_MAX_RECORDS = NATIVE_WIRE_LIMITS.maxRecords;
export const SLICE_MAX_TEXT_BYTES = NATIVE_WIRE_LIMITS.maxTextBytes;
export const SLICE_MAX_MEDIA_BATCH_BYTES = NATIVE_WIRE_LIMITS.maxMediaBatchBytes;
export const SLICE_MUTATION_TAGS = NATIVE_WIRE_MUTATION_TAG_VALUES;

const U64_BYTES = 8;
const HANDLE_BYTES = 24;

export interface SliceHandle {
  readonly session: bigint;
  readonly node: bigint;
  readonly generation: bigint;
}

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
  | Readonly<{
      readonly kind: "set-style-classes";
      readonly handle: SliceHandle;
      readonly source: string;
    }>
  | Readonly<{
      readonly kind: "set-custom-paint";
      readonly handle: SliceHandle;
      readonly value: SliceCustomPaintNodeValue | null;
    }>
  | Readonly<{
      readonly kind: "set-style-authoring";
      readonly handle: SliceHandle;
      readonly source: Uint8Array | null;
    }>
  | Readonly<{
      readonly kind: "set-style-authoring-theme";
      readonly session: bigint;
      readonly source: Uint8Array | null;
      readonly light: boolean;
      readonly ascii: boolean;
    }>
  | Readonly<{ readonly kind: "commit"; readonly transaction: bigint }>;

export interface SliceMutationBatch {
  readonly revision: SliceRevision;
  readonly operations: readonly SliceMutation[];
}

export type { SliceMutationErrorCode } from "./mutation-slice-error.ts";

const textEncoder = new TextEncoder();

export function encodeSliceMutationBatch(batch: SliceMutationBatch): Uint8Array {
  const revision = Object.freeze({ major: batch.revision.major, minor: batch.revision.minor });
  validateBatch({ revision, operations: batch.operations });
  const chunks: Uint8Array[] = [];
  let total = SLICE_MUTATION_HEADER_BYTES;
  for (const operation of batch.operations) {
    const chunk = encodeOperation(operation, revision);
    total += chunk.byteLength;
    if (total > SLICE_MAX_BATCH_BYTES) {
      throw new SliceMutationError("batch-limit", "encoded mutation batch exceeds its byte limit");
    }
    chunks.push(chunk);
  }

  const encoded = new Uint8Array(total);
  encoded.set(SLICE_MUTATION_MAGIC, 0);
  const view = new DataView(encoded.buffer, encoded.byteOffset, encoded.byteLength);
  view.setUint16(4, revision.major, true);
  view.setUint16(6, revision.minor, true);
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
    const decoded = decodeOperation(view, offset, revision);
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
  let aggregateTextBytes = 0;
  let aggregateMediaBytes = 0;
  for (const [index, operation] of batch.operations.entries()) {
    if (operation.kind === "set-style-parameter") {
      validateStyleParameterRevision(batch.revision);
    }
    validateStyleClassRevision(batch.revision, operation);
    validateCustomPaintRevision(batch.revision, operation);
    if (
      operation.kind === "set-style-authoring" ||
      operation.kind === "set-style-authoring-theme"
    ) {
      requireAuthoringRevision(batch.revision);
    }
    aggregateTextBytes += operationTextBytes(operation);
    if (aggregateTextBytes > SLICE_MAX_TEXT_BYTES) {
      throw new SliceMutationError("batch-limit", "mutation text exceeds its aggregate byte limit");
    }
    aggregateMediaBytes += operationMediaBytes(operation);
    if (aggregateMediaBytes > SLICE_MAX_MEDIA_BATCH_BYTES) {
      throw new SliceMutationError(
        "batch-limit",
        "mutation media exceeds its aggregate byte limit",
      );
    }
    if (operation.kind === "commit") {
      commits += 1;
      if (index !== batch.operations.length - 1) {
        throw new SliceMutationError("commit-invalid", "commit must be the final operation");
      }
      assertU64(operation.transaction, "transaction");
      continue;
    }
    validateMutationOperation(operation);
  }
  if (commits !== 1) {
    throw new SliceMutationError("commit-invalid", "mutation batch must contain one final commit");
  }
}

function operationMediaBytes(operation: SliceMutation): number {
  return operation.kind === "set-property" || operation.kind === "set-style"
    ? propertyValueMediaBytes(operation.value)
    : 0;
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
    case "set-style-classes":
      return encodeText(operation.source).byteLength;
    case "set-custom-paint":
      return operation.value === null ? 0 : customPaintTextBytes(operation.value);
    case "set-style-authoring":
    case "set-style-authoring-theme":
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

function validateStyleClassRevision(revision: SliceRevision, operation: SliceMutation): void {
  if (operation.kind === "set-style-classes" && revision.minor < 3) {
    throw new SliceMutationError(
      "invalid-revision",
      "set-style-classes requires mutation protocol revision 0.3 or newer",
    );
  }
}

function validateStyleParameterRevision(revision: SliceRevision): void {
  if (revision.minor < 2) {
    throw new SliceMutationError(
      "invalid-revision",
      "set-style-parameter requires mutation protocol revision 0.2 or newer",
    );
  }
}

function validateCustomPaintRevision(revision: SliceRevision, operation: SliceMutation): void {
  if (operation.kind === "set-custom-paint" && revision.minor < 4) {
    throw new SliceMutationError(
      "invalid-revision",
      "set-custom-paint requires mutation protocol revision 0.4 or newer",
    );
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

function encodeOperation(operation: SliceMutation, revision: SliceRevision): Uint8Array {
  switch (operation.kind) {
    case "create-root": {
      const bytes = new Uint8Array(1 + HANDLE_BYTES);
      bytes[0] = NATIVE_WIRE_MUTATION_TAGS.createRoot;
      writeHandle(bytes, 1, operation.handle);
      return bytes;
    }
    case "create-view": {
      const bytes = new Uint8Array(1 + HANDLE_BYTES * 2);
      bytes[0] = NATIVE_WIRE_MUTATION_TAGS.createView;
      writeHandle(bytes, 1, operation.handle);
      writeHandle(bytes, 1 + HANDLE_BYTES, operation.parent);
      return bytes;
    }
    case "create-text": {
      const text = encodeText(operation.text);
      const bytes = new Uint8Array(1 + HANDLE_BYTES * 2 + 4 + text.byteLength);
      bytes[0] = NATIVE_WIRE_MUTATION_TAGS.createText;
      writeHandle(bytes, 1, operation.handle);
      writeHandle(bytes, 1 + HANDLE_BYTES, operation.parent);
      new DataView(bytes.buffer).setUint32(1 + HANDLE_BYTES * 2, text.byteLength, true);
      bytes.set(text, 1 + HANDLE_BYTES * 2 + 4);
      return bytes;
    }
    case "set-text": {
      const text = encodeText(operation.text);
      const bytes = new Uint8Array(1 + HANDLE_BYTES + 4 + text.byteLength);
      bytes[0] = NATIVE_WIRE_MUTATION_TAGS.setText;
      writeHandle(bytes, 1, operation.handle);
      new DataView(bytes.buffer).setUint32(1 + HANDLE_BYTES, text.byteLength, true);
      bytes.set(text, 1 + HANDLE_BYTES + 4);
      return bytes;
    }
    case "append": {
      const bytes = new Uint8Array(1 + HANDLE_BYTES * 2);
      bytes[0] = NATIVE_WIRE_MUTATION_TAGS.append;
      writeHandle(bytes, 1, operation.parent);
      writeHandle(bytes, 1 + HANDLE_BYTES, operation.child);
      return bytes;
    }
    case "callback-token": {
      const bytes = new Uint8Array(1 + HANDLE_BYTES + U64_BYTES);
      bytes[0] = NATIVE_WIRE_MUTATION_TAGS.callbackToken;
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
      return encodePropertyOperation(operation, revision);
    case "insert-text":
    case "delete-text":
      return encodeTextOperation(operation);
    case "set-style-parameter": {
      const bytes = encodeStyleParameterOperation(operation);
      const valueOffset = 1 + U64_BYTES * 2 + 8;
      if (
        bytes[valueOffset] === 6 &&
        (bytes[valueOffset + 1] === 2 || bytes[valueOffset + 1] === 3)
      )
        requireRichRevision(revision);
      return bytes;
    }
    case "set-style-classes": {
      const source = encodeText(operation.source);
      const bytes = new Uint8Array(1 + HANDLE_BYTES + 4 + source.byteLength);
      bytes[0] = NATIVE_WIRE_MUTATION_TAGS.setStyleClasses;
      writeHandle(bytes, 1, operation.handle);
      new DataView(bytes.buffer).setUint32(1 + HANDLE_BYTES, source.byteLength, true);
      bytes.set(source, 1 + HANDLE_BYTES + 4);
      return bytes;
    }
    case "set-style-authoring":
    case "set-style-authoring-theme":
      return encodeAuthoringOperation(operation);
    case "set-custom-paint": {
      if (operation.value === null) {
        const bytes = new Uint8Array(1 + HANDLE_BYTES + 1);
        bytes[0] = NATIVE_WIRE_MUTATION_TAGS.setCustomPaint;
        writeHandle(bytes, 1, operation.handle);
        bytes[1 + HANDLE_BYTES] = 0;
        return bytes;
      }
      const value = encodeCustomPaintNode(operation.value);
      const bytes = new Uint8Array(1 + HANDLE_BYTES + 1 + value.byteLength);
      bytes[0] = NATIVE_WIRE_MUTATION_TAGS.setCustomPaint;
      writeHandle(bytes, 1, operation.handle);
      bytes[1 + HANDLE_BYTES] = 1;
      bytes.set(value, 1 + HANDLE_BYTES + 1);
      return bytes;
    }
    case "commit": {
      const bytes = new Uint8Array(1 + U64_BYTES);
      bytes[0] = NATIVE_WIRE_MUTATION_TAGS.commit;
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
  bytes[0] =
    operation.kind === "remove"
      ? NATIVE_WIRE_MUTATION_TAGS.remove
      : operation.kind === "delete"
        ? NATIVE_WIRE_MUTATION_TAGS.delete
        : NATIVE_WIRE_MUTATION_TAGS.insertBefore;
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
  revision: SliceRevision,
): Uint8Array {
  const name = encodeText(operation.name);
  const value = "value" in operation ? encodePropertyValue(operation.value) : new Uint8Array();
  const bytes = new Uint8Array(1 + HANDLE_BYTES + 4 + name.byteLength + value.byteLength);
  const tag =
    operation.kind === "set-property"
      ? NATIVE_WIRE_MUTATION_TAGS.setProperty
      : operation.kind === "remove-property"
        ? NATIVE_WIRE_MUTATION_TAGS.removeProperty
        : operation.kind === "set-style"
          ? NATIVE_WIRE_MUTATION_TAGS.setStyle
          : NATIVE_WIRE_MUTATION_TAGS.removeStyle;
  if (value[0] === 4 || value[0] === 5) validateRichProperty(revision, tag);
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
    bytes[0] = NATIVE_WIRE_MUTATION_TAGS.deleteText;
    writeHandle(bytes, 1, operation.handle);
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    view.setUint32(1 + HANDLE_BYTES, operation.offset, true);
    view.setUint32(1 + HANDLE_BYTES + 4, operation.length, true);
    return bytes;
  }
  const text = encodeText(operation.text);
  const bytes = new Uint8Array(1 + HANDLE_BYTES + 8 + text.byteLength);
  bytes[0] = NATIVE_WIRE_MUTATION_TAGS.insertText;
  writeHandle(bytes, 1, operation.handle);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  view.setUint32(1 + HANDLE_BYTES, operation.offset, true);
  view.setUint32(1 + HANDLE_BYTES + 4, text.byteLength, true);
  bytes.set(text, 1 + HANDLE_BYTES + 8);
  return bytes;
}

function decodeOperation(
  view: DataView,
  offset: number,
  revision: SliceRevision,
): { readonly operation: SliceMutation; readonly offset: number } {
  const tag = readU8(view, offset);
  const payloadOffset = offset + 1;
  switch (tag) {
    case NATIVE_WIRE_MUTATION_TAGS.createRoot:
      return {
        operation: { kind: "create-root", handle: readHandle(view, payloadOffset) },
        offset: payloadOffset + HANDLE_BYTES,
      };
    case NATIVE_WIRE_MUTATION_TAGS.createView:
      return {
        operation: {
          kind: "create-view",
          handle: readHandle(view, payloadOffset),
          parent: readHandle(view, payloadOffset + HANDLE_BYTES),
        },
        offset: payloadOffset + HANDLE_BYTES * 2,
      };
    case NATIVE_WIRE_MUTATION_TAGS.createText: {
      const handle = readHandle(view, payloadOffset);
      const parent = readHandle(view, payloadOffset + HANDLE_BYTES);
      const textOffset = payloadOffset + HANDLE_BYTES * 2;
      const text = readText(view, textOffset);
      return {
        operation: { kind: "create-text", handle, parent, text: text.value },
        offset: text.offset,
      };
    }
    case NATIVE_WIRE_MUTATION_TAGS.setText: {
      const handle = readHandle(view, payloadOffset);
      const text = readText(view, payloadOffset + HANDLE_BYTES);
      return { operation: { kind: "set-text", handle, text: text.value }, offset: text.offset };
    }
    case NATIVE_WIRE_MUTATION_TAGS.append:
      return {
        operation: {
          kind: "append",
          parent: readHandle(view, payloadOffset),
          child: readHandle(view, payloadOffset + HANDLE_BYTES),
        },
        offset: payloadOffset + HANDLE_BYTES * 2,
      };
    case NATIVE_WIRE_MUTATION_TAGS.callbackToken:
      return {
        operation: {
          kind: "callback-token",
          handle: readHandle(view, payloadOffset),
          token: readU64(view, payloadOffset + HANDLE_BYTES),
        },
        offset: payloadOffset + HANDLE_BYTES + U64_BYTES,
      };
    case NATIVE_WIRE_MUTATION_TAGS.commit:
      return {
        operation: { kind: "commit", transaction: readU64(view, payloadOffset) },
        offset: payloadOffset + U64_BYTES,
      };
    case NATIVE_WIRE_MUTATION_TAGS.setStyleParameter: {
      validateStyleParameterRevision(revision);
      const parameter = readStyleParameterId(view, payloadOffset);
      const valueOffset = payloadOffset + U64_BYTES * 2 + 8;
      if (readU8(view, valueOffset) === 6) {
        const colorTag = readU8(view, valueOffset + 1);
        if (colorTag === 2 || colorTag === 3) requireRichRevision(revision);
      }
      const value = readStyleParameterValue(view, valueOffset);
      return {
        operation: { kind: "set-style-parameter", parameter: parameter.value, value: value.value },
        offset: value.offset,
      };
    }
    case NATIVE_WIRE_MUTATION_TAGS.setStyleClasses: {
      const handle = readHandle(view, payloadOffset);
      const source = readText(view, payloadOffset + HANDLE_BYTES);
      return {
        operation: { kind: "set-style-classes", handle, source: source.value },
        offset: source.offset,
      };
    }
    case NATIVE_WIRE_MUTATION_TAGS.setStyleAuthoring:
    case NATIVE_WIRE_MUTATION_TAGS.setStyleAuthoringTheme:
      return readAuthoringOperation(view, payloadOffset, tag, revision);
    case NATIVE_WIRE_MUTATION_TAGS.setCustomPaint: {
      if (revision.minor < 4) {
        throw new SliceMutationError(
          "invalid-revision",
          "set-custom-paint requires mutation protocol revision 0.4 or newer",
        );
      }
      const handle = readHandle(view, payloadOffset);
      const presentOffset = payloadOffset + HANDLE_BYTES;
      const present = readU8(view, presentOffset);
      if (present === 0) {
        return {
          operation: { kind: "set-custom-paint", handle, value: null },
          offset: presentOffset + 1,
        };
      }
      if (present !== 1) {
        throw new SliceMutationError("invalid-operation", "custom paint value presence is invalid");
      }
      const value = readCustomPaintNode(view, presentOffset + 1);
      return {
        operation: { kind: "set-custom-paint", handle, value: value.value },
        offset: value.offset,
      };
    }
    default:
      if (tag >= NATIVE_WIRE_MUTATION_TAGS.remove && tag <= NATIVE_WIRE_MUTATION_TAGS.deleteText) {
        return decodeExtendedOperation(view, payloadOffset, tag, revision);
      }
      throw new SliceMutationError("invalid-operation", `mutation operation tag ${tag} is unknown`);
  }
}

function decodeExtendedOperation(
  view: DataView,
  payloadOffset: number,
  tag: number,
  revision: SliceRevision,
): { readonly operation: SliceMutation; readonly offset: number } {
  if (tag === NATIVE_WIRE_MUTATION_TAGS.remove) {
    return {
      operation: {
        kind: "remove",
        parent: readHandle(view, payloadOffset),
        child: readHandle(view, payloadOffset + HANDLE_BYTES),
      },
      offset: payloadOffset + HANDLE_BYTES * 2,
    };
  }
  if (tag === NATIVE_WIRE_MUTATION_TAGS.delete) {
    return {
      operation: { kind: "delete", handle: readHandle(view, payloadOffset) },
      offset: payloadOffset + HANDLE_BYTES,
    };
  }
  if (tag === NATIVE_WIRE_MUTATION_TAGS.insertBefore) {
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
  if (tag === NATIVE_WIRE_MUTATION_TAGS.setProperty || tag === NATIVE_WIRE_MUTATION_TAGS.setStyle) {
    const handle = readHandle(view, payloadOffset);
    const name = readText(view, payloadOffset + HANDLE_BYTES);
    const valueTag = readU8(view, name.offset);
    if (valueTag === 4 || valueTag === 5) validateRichProperty(revision, tag);
    const value = readPropertyValue(view, name.offset);
    return {
      operation: {
        kind: tag === NATIVE_WIRE_MUTATION_TAGS.setProperty ? "set-property" : "set-style",
        handle,
        name: name.value,
        value: value.value,
      },
      offset: value.offset,
    };
  }
  if (
    tag === NATIVE_WIRE_MUTATION_TAGS.removeProperty ||
    tag === NATIVE_WIRE_MUTATION_TAGS.removeStyle
  ) {
    const handle = readHandle(view, payloadOffset);
    const name = readText(view, payloadOffset + HANDLE_BYTES);
    return {
      operation: {
        kind: tag === NATIVE_WIRE_MUTATION_TAGS.removeProperty ? "remove-property" : "remove-style",
        handle,
        name: name.value,
      },
      offset: name.offset,
    };
  }
  if (tag === NATIVE_WIRE_MUTATION_TAGS.insertText) {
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

function readText(
  view: DataView,
  offset: number,
): { readonly value: string; readonly offset: number } {
  return readBoundedText(view, offset, SLICE_MAX_TEXT_BYTES);
}

function requireRichRevision(revision: SliceRevision): void {
  if (revision.minor < 6)
    throw new SliceMutationError(
      "invalid-revision",
      "rich paint values require mutation revision 0.6",
    );
}

function validateRichProperty(revision: SliceRevision, operationTag: number): void {
  if (operationTag !== NATIVE_WIRE_MUTATION_TAGS.setStyle)
    throw new SliceMutationError("invalid-operation", "rich paint values require set-style");
  requireRichRevision(revision);
}
