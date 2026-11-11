import { NATIVE_WIRE_LIMITS, NATIVE_WIRE_MUTATION_TAGS } from "../spec/index.ts";
import { SliceMutationError } from "./mutation-slice-error.ts";
import { encodePropertyValue } from "./mutation-value-slice.ts";
import { writeHandle } from "./slice-io.ts";
import type { SliceRevision } from "./custom-paint-slice.ts";
import type { SliceMutation } from "./mutation-slice.ts";

export const HANDLE_BYTES = 24;

const textEncoder = new TextEncoder();

export function encodeText(text: string): Uint8Array {
  if (typeof text !== "string") {
    throw new SliceMutationError("invalid-text", "text must be a string");
  }
  const bytes = textEncoder.encode(text);
  if (bytes.byteLength > NATIVE_WIRE_LIMITS.maxTextBytes) {
    throw new SliceMutationError("batch-limit", "text exceeds its byte limit");
  }
  return bytes;
}

export function requireRichRevision(revision: SliceRevision): void {
  if (revision.minor < 6)
    throw new SliceMutationError(
      "invalid-revision",
      "rich paint values require mutation revision 0.6",
    );
}

export function validateRichProperty(revision: SliceRevision, operationTag: number): void {
  if (operationTag !== NATIVE_WIRE_MUTATION_TAGS.setStyle)
    throw new SliceMutationError("invalid-operation", "rich paint values require set-style");
  requireRichRevision(revision);
}

export function encodeRelationshipOperation(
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

export function encodePropertyOperation(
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

export function encodeTextOperation(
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
