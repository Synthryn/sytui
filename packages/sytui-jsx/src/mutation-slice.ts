export const SLICE_MUTATION_MAGIC = [83, 89, 84, 77] as const;
export const SLICE_MUTATION_HEADER_BYTES = 10;
export const SLICE_PROTOCOL_REVISION = Object.freeze({ major: 0, minor: 1 });
export const SLICE_MAX_BATCH_BYTES = 1_048_576;
export const SLICE_MAX_RECORDS = 4_096;
export const SLICE_MAX_TEXT_BYTES = 65_536;

const MAX_U64 = (1n << 64n) - 1n;
const U64_BYTES = 8;
const HANDLE_BYTES = 24;

export type SliceRevision = Readonly<{ readonly major: number; readonly minor: number }>;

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
  for (const [index, operation] of batch.operations.entries()) {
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
        break;
      case "callback-token":
        validateHandle(operation.handle);
        assertU64(operation.token, "callback token");
        break;
      default:
        throw new SliceMutationError("invalid-operation", "mutation operation kind is unknown");
    }
  }
  if (commits !== 1) {
    throw new SliceMutationError("commit-invalid", "mutation batch must contain one final commit");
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

function assertU64(value: bigint, label: string): void {
  if (typeof value !== "bigint" || value <= 0n || value > MAX_U64) {
    throw new SliceMutationError("invalid-identifier", `${label} must be a non-zero uint64`);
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
    default:
      throw new SliceMutationError("invalid-operation", `mutation operation tag ${tag} is unknown`);
  }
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
