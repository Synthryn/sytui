import { NATIVE_WIRE_MUTATION_TAGS } from "../spec/index.ts";
import type { SliceMutation, SliceRevision } from "./mutation-slice.ts";
import {
  STYLE_AUTHORING_DIGEST,
  STYLE_AUTHORING_LIMITS,
  STYLE_AUTHORING_REVISION,
  STYLE_AUTHORING_ROOT_TAGS,
  STYLE_AUTHORING_VALUE_TAGS,
} from "./generated/style-authoring.ts";
import { SliceMutationError } from "./mutation-slice-error.ts";
import {
  ensureAvailable,
  readHandle,
  writeHandle,
  writeU64,
  readU8,
  readU32,
  readU64,
} from "./slice-io.ts";

type RootKind = keyof typeof STYLE_AUTHORING_ROOT_TAGS;
const magic = [83, 89, 83, 65] as const;
const digest = Uint8Array.from(STYLE_AUTHORING_DIGEST.match(/../gu) ?? [], (byte) =>
  Number.parseInt(byte, 16),
);

/** Transport checks only; Rust admits the nested original data and its semantics. */
export function validateAuthoringPacket(source: Uint8Array | null, kind: RootKind): void {
  if (source === null) return;
  validatePacketSize(source);
  const view = new DataView(source.buffer, source.byteOffset, source.byteLength);
  if (
    !magic.every((byte, index) => source[index] === byte) ||
    view.getUint16(4, true) !== STYLE_AUTHORING_REVISION.major ||
    view.getUint16(6, true) !== STYLE_AUTHORING_REVISION.minor ||
    !digest.every((byte, index) => source[index + 8] === byte) ||
    source[40] !== STYLE_AUTHORING_ROOT_TAGS[kind] ||
    source[41] !== STYLE_AUTHORING_VALUE_TAGS.record ||
    view.getUint32(42, true) !== source.byteLength - 50 ||
    view.getUint32(46, true) > STYLE_AUTHORING_LIMITS.entries
  ) {
    throw new SliceMutationError(
      "invalid-value",
      "original style authoring envelope is incompatible",
    );
  }
}

export function validateAuthoringPreferences(
  source: Uint8Array | null,
  light: boolean,
  ascii: boolean,
): void {
  if (typeof light !== "boolean" || typeof ascii !== "boolean") {
    throw new SliceMutationError("invalid-value", "authoring theme preferences must be boolean");
  }
  if (source === null && (light || ascii)) {
    throw new SliceMutationError(
      "invalid-operation",
      "removed authoring themes cannot retain preferences",
    );
  }
}

function encodeAuthoringValue(source: Uint8Array | null, kind: RootKind): Uint8Array {
  if (source === null) return Uint8Array.of(0);
  validatePacketSize(source);
  const bytes = new Uint8Array(5 + source.byteLength);
  bytes[0] = 1;
  new DataView(bytes.buffer).setUint32(1, source.byteLength, true);
  bytes.set(source, 5);
  validateAuthoringPacket(bytes.subarray(5), kind);
  return bytes;
}

function readAuthoringValue(
  view: DataView,
  offset: number,
  kind: RootKind,
): Readonly<{ value: Uint8Array | null; offset: number }> {
  const present = readU8(view, offset);
  if (present === 0) return { value: null, offset: offset + 1 };
  if (present !== 1) {
    throw new SliceMutationError("invalid-operation", "original style source presence is invalid");
  }
  const length = readU32(view, offset + 1);
  if (length > STYLE_AUTHORING_LIMITS.packetBytes) {
    throw new SliceMutationError("batch-limit", "original style source exceeds its packet limit");
  }
  const start = offset + 5;
  ensureAvailable(view, start, length);
  const value = new Uint8Array(view.buffer, view.byteOffset + start, length).slice();
  validateAuthoringPacket(value, kind);
  return { value, offset: start + length };
}

function validatePacketSize(source: Uint8Array): void {
  if (!(source instanceof Uint8Array) || !ArrayBuffer.isView(source)) {
    throw new SliceMutationError("invalid-value", "original style sources must be byte arrays");
  }
  if (source.byteLength < 50) {
    throw new SliceMutationError(
      "invalid-value",
      "original style authoring envelope is incomplete",
    );
  }
  if (source.byteLength > STYLE_AUTHORING_LIMITS.packetBytes) {
    throw new SliceMutationError("batch-limit", "original style source exceeds its packet limit");
  }
}

export function requireAuthoringRevision(revision: SliceRevision): void {
  if (revision.minor < 7) {
    throw new SliceMutationError(
      "invalid-revision",
      "original style sources require mutation protocol revision 0.7 or newer",
    );
  }
}

type AuthoringMutation = Extract<
  SliceMutation,
  { readonly kind: "set-style-authoring" | "set-style-authoring-theme" }
>;
const HANDLE_BYTES = 24;
const U64_BYTES = 8;

export function encodeAuthoringOperation(operation: AuthoringMutation): Uint8Array {
  if (operation.kind === "set-style-authoring") {
    const value = encodeAuthoringValue(operation.source, "node");
    const bytes = new Uint8Array(1 + HANDLE_BYTES + value.byteLength);
    bytes[0] = NATIVE_WIRE_MUTATION_TAGS.setStyleAuthoring;
    writeHandle(bytes, 1, operation.handle);
    bytes.set(value, 1 + HANDLE_BYTES);
    return bytes;
  }
  const { session, source, light, ascii } = operation;
  validateAuthoringPreferences(source, light, ascii);
  const value = encodeAuthoringValue(source, "theme");
  const bytes = new Uint8Array(1 + U64_BYTES + 1 + value.byteLength);
  bytes[0] = NATIVE_WIRE_MUTATION_TAGS.setStyleAuthoringTheme;
  writeU64(bytes, 1, session);
  bytes[1 + U64_BYTES] = Number(light) | (Number(ascii) << 1);
  bytes.set(value, 1 + U64_BYTES + 1);
  return bytes;
}

export function readAuthoringOperation(
  view: DataView,
  payloadOffset: number,
  tag: 20 | 21,
  revision: SliceRevision,
): Readonly<{ operation: AuthoringMutation; offset: number }> {
  requireAuthoringRevision(revision);
  if (tag === NATIVE_WIRE_MUTATION_TAGS.setStyleAuthoring) {
    const handle = readHandle(view, payloadOffset);
    const source = readAuthoringValue(view, payloadOffset + HANDLE_BYTES, "node");
    return {
      operation: { kind: "set-style-authoring", handle, source: source.value },
      offset: source.offset,
    };
  }
  const session = readU64(view, payloadOffset);
  const flags = readU8(view, payloadOffset + U64_BYTES);
  if (flags > 3)
    throw new SliceMutationError(
      "invalid-operation",
      "authoring theme preference bits are invalid",
    );
  const source = readAuthoringValue(view, payloadOffset + U64_BYTES + 1, "theme");
  const light = (flags & 1) !== 0;
  const ascii = (flags & 2) !== 0;
  validateAuthoringPreferences(source.value, light, ascii);
  return {
    operation: { kind: "set-style-authoring-theme", session, source: source.value, light, ascii },
    offset: source.offset,
  };
}
