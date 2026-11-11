import { validateProgramOperation } from "./program-slice.ts";
import { validateAuthoringPacket, validateAuthoringPreferences } from "./style-authoring-slice.ts";
import { SliceMutationError } from "./mutation-slice-error.ts";
import { validateCustomPaintNode } from "./custom-paint-slice.ts";
import { validatePropertyValue } from "./mutation-value-slice.ts";
import { validateStyleParameterId, validateStyleParameterValue } from "./style-parameter-slice.ts";
import type { SliceHandle, SliceMutation } from "./mutation-slice.ts";

export function validateMutationOperation(operation: SliceMutation): void {
  if (isStyleFamily(operation)) {
    validateStyleOperation(operation);
    return;
  }
  switch (operation.kind) {
    case "create-root":
    case "delete":
      validateHandle(operation.handle);
      break;
    case "create-view":
      validateHandle(operation.handle);
      validateHandle(operation.parent);
      break;
    case "create-text":
      validateHandle(operation.handle);
      validateHandle(operation.parent);
      validateText(operation.text);
      break;
    case "set-text":
      validateHandle(operation.handle);
      validateText(operation.text);
      break;
    case "append":
    case "remove":
      validateHandle(operation.parent);
      validateHandle(operation.child);
      rejectSame(operation.parent, operation.child, operation.kind);
      break;
    case "callback-token":
      validateHandle(operation.handle);
      assertU64(operation.token, "callback token");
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
        throw new SliceMutationError("invalid-operation", "insert-before handles must be distinct");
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
      if (validateText(operation.text).byteLength === 0) {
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
  }
}

type StyleFamilyKind =
  | "set-style-parameter"
  | "set-style-classes"
  | "set-style-authoring"
  | "set-style-authoring-theme"
  | "set-custom-paint"
  | "register-programs"
  | "attach-programs"
  | "retire-programs"
  | "set-theme-scope"
  | "remove-theme-scope"
  | "commit";
type StyleFamilyOperation = Extract<SliceMutation, { readonly kind: StyleFamilyKind }>;

const STYLE_FAMILY: Readonly<Record<StyleFamilyKind, true>> = {
  "set-style-parameter": true,
  "set-style-classes": true,
  "set-style-authoring": true,
  "set-style-authoring-theme": true,
  "set-custom-paint": true,
  "register-programs": true,
  "attach-programs": true,
  "retire-programs": true,
  "set-theme-scope": true,
  "remove-theme-scope": true,
  commit: true,
};

function isStyleFamily(operation: SliceMutation): operation is StyleFamilyOperation {
  return Object.hasOwn(STYLE_FAMILY, operation.kind);
}

function validateStyleOperation(operation: StyleFamilyOperation): void {
  switch (operation.kind) {
    case "set-style-parameter":
      validateStyleParameterId(operation.parameter);
      validateStyleParameterValue(operation.value);
      break;
    case "set-style-classes":
      validateHandle(operation.handle);
      validateText(operation.source);
      break;
    case "set-style-authoring":
      validateHandle(operation.handle);
      validateAuthoringPacket(operation.source, "node");
      break;
    case "set-style-authoring-theme":
      assertU64(operation.session, "session");
      validateAuthoringPacket(operation.source, "theme");
      validateAuthoringPreferences(operation.source, operation.light, operation.ascii);
      break;
    case "set-custom-paint":
      validateHandle(operation.handle);
      if (operation.value !== null) validateCustomPaintNode(operation.value);
      break;
    case "register-programs":
    case "attach-programs":
    case "retire-programs":
    case "set-theme-scope":
    case "remove-theme-scope":
      validateProgramOperation(operation);
      break;
    case "commit":
      assertU64(operation.transaction, "transaction");
      break;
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
  if (validateText(name).byteLength === 0) {
    throw new SliceMutationError("invalid-operation", "property and style names must not be empty");
  }
}

function validateText(text: string): Uint8Array {
  if (typeof text !== "string") {
    throw new SliceMutationError("invalid-text", "text must be a string");
  }
  const bytes = new TextEncoder().encode(text);
  if (bytes.byteLength > 65_536) {
    throw new SliceMutationError("batch-limit", "text exceeds its byte limit");
  }
  return bytes;
}

function assertU64(value: bigint, label: string): void {
  if (typeof value !== "bigint" || value <= 0n || value > (1n << 64n) - 1n) {
    throw new SliceMutationError("invalid-identifier", `${label} must be a non-zero uint64`);
  }
}

function assertU32(value: number, label: string): void {
  if (!Number.isSafeInteger(value) || value < 0 || value > 0xffff_ffff) {
    throw new SliceMutationError("invalid-value", `${label} must be a uint32`);
  }
}
