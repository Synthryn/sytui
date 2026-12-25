import { unreachable } from "../runtime/unreachable.ts";
import { NATIVE_WIRE_MUTATION_TAGS } from "../spec/index.ts";
import { SliceMutationError } from "./mutation-slice-error.ts";
import type { SliceMutation } from "./mutation-slice.ts";
import {
  assertU64,
  ensureAvailable,
  HANDLE_BYTES,
  readHandle,
  readText,
  readU32,
  writeHandle,
} from "./slice-io.ts";

/** Mirrors `RECORD_LIMITS` and the native theme scope store bounds. */
export const PROGRAM_LIMITS = Object.freeze({
  programs: 256,
  packetBytes: 262_144,
  variables: 512,
  textBytes: 8192,
} as const);

const U32_MAX = 0xffff_ffff;
const encoder = new TextEncoder();

export type ProgramMutation = Extract<
  SliceMutation,
  {
    readonly kind:
      | "register-programs"
      | "attach-programs"
      | "retire-programs"
      | "set-theme-scope"
      | "remove-theme-scope";
  }
>;

export function isProgramTag(tag: number): boolean {
  return (
    tag >= NATIVE_WIRE_MUTATION_TAGS.registerPrograms &&
    tag <= NATIVE_WIRE_MUTATION_TAGS.removeThemeScope
  );
}

function invalid(message: string): never {
  throw new SliceMutationError("invalid-operation", message);
}

function assertU32(value: number, label: string, nonzero: boolean): void {
  if (!Number.isInteger(value) || value < (nonzero ? 1 : 0) || value > U32_MAX) {
    invalid(`${label} must be a ${nonzero ? "non-zero " : ""}uint32`);
  }
}

function assertIds(ids: readonly number[], label: string): void {
  if (ids.length > PROGRAM_LIMITS.programs) invalid(`${label} exceeds ${PROGRAM_LIMITS.programs}`);
  const seen = new Set<number>();
  for (const id of ids) {
    assertU32(id, "program id", true);
    if (seen.has(id)) invalid(`${label} repeats program id ${id}`);
    seen.add(id);
  }
}

function text(value: string): Uint8Array {
  if (typeof value !== "string")
    throw new SliceMutationError("invalid-text", "text must be a string");
  const bytes = encoder.encode(value);
  if (bytes.byteLength > PROGRAM_LIMITS.textBytes) {
    throw new SliceMutationError("batch-limit", "theme variable text exceeds its byte limit");
  }
  return bytes;
}

export function validateProgramOperation(operation: ProgramMutation): void {
  switch (operation.kind) {
    case "register-programs": {
      if (operation.programs.length === 0 || operation.programs.length > PROGRAM_LIMITS.programs) {
        invalid("register-programs carries 1..256 packets");
      }
      for (const packet of operation.programs) {
        if (packet.byteLength === 0 || packet.byteLength > PROGRAM_LIMITS.packetBytes) {
          invalid("program packet size is out of bounds");
        }
      }
      break;
    }
    case "attach-programs":
      assertU64(operation.handle.session, "session");
      assertU64(operation.handle.node, "node");
      assertU64(operation.handle.generation, "generation");
      assertU32(operation.themeScopeId, "theme scope id", false);
      assertIds(operation.programIds, "attach-programs");
      break;
    case "retire-programs":
      if (operation.programIds.length === 0) invalid("retire-programs needs program ids");
      assertIds(operation.programIds, "retire-programs");
      break;
    case "set-theme-scope": {
      assertU32(operation.scopeId, "theme scope id", false);
      assertU32(operation.parentScopeId, "parent theme scope id", false);
      // Scope 0 is the session root and the only scope that is its own parent.
      if (operation.scopeId === 0 && operation.parentScopeId !== 0) {
        invalid("the root theme scope has no parent");
      }
      if (operation.scopeId !== 0 && operation.scopeId === operation.parentScopeId) {
        invalid("theme scope is its own parent");
      }
      if (operation.variables.length > PROGRAM_LIMITS.variables) {
        invalid(`theme scope declares more than ${PROGRAM_LIMITS.variables} variables`);
      }
      const names = new Set<string>();
      for (const [name, value] of operation.variables) {
        if (text(name).byteLength === 0 || names.has(name))
          invalid("theme variable name is invalid");
        names.add(name);
        text(value);
      }
      break;
    }
    case "remove-theme-scope":
      assertU32(operation.scopeId, "theme scope id", true);
      break;
  }
}

export function programOperationTextBytes(operation: ProgramMutation): number {
  if (operation.kind !== "set-theme-scope") return 0;
  let bytes = 0;
  for (const [name, value] of operation.variables)
    bytes += text(name).byteLength + text(value).byteLength;
  return bytes;
}

function u32(view: DataView, offset: number, value: number): number {
  view.setUint32(offset, value, true);
  return offset + 4;
}

export function encodeProgramOperation(operation: ProgramMutation): Uint8Array {
  switch (operation.kind) {
    case "register-programs": {
      let size = 1 + 4;
      for (const packet of operation.programs) size += 4 + packet.byteLength;
      const bytes = new Uint8Array(size);
      const view = new DataView(bytes.buffer);
      bytes[0] = NATIVE_WIRE_MUTATION_TAGS.registerPrograms;
      let offset = u32(view, 1, operation.programs.length);
      for (const packet of operation.programs) {
        offset = u32(view, offset, packet.byteLength);
        bytes.set(packet, offset);
        offset += packet.byteLength;
      }
      return bytes;
    }
    case "attach-programs": {
      const bytes = new Uint8Array(1 + HANDLE_BYTES + 4 + operation.programIds.length * 4 + 4);
      const view = new DataView(bytes.buffer);
      bytes[0] = NATIVE_WIRE_MUTATION_TAGS.attachPrograms;
      writeHandle(bytes, 1, operation.handle);
      let offset = u32(view, 1 + HANDLE_BYTES, operation.programIds.length);
      for (const id of operation.programIds) offset = u32(view, offset, id);
      u32(view, offset, operation.themeScopeId);
      return bytes;
    }
    case "retire-programs": {
      const bytes = new Uint8Array(1 + 4 + operation.programIds.length * 4);
      const view = new DataView(bytes.buffer);
      bytes[0] = NATIVE_WIRE_MUTATION_TAGS.retirePrograms;
      let offset = u32(view, 1, operation.programIds.length);
      for (const id of operation.programIds) offset = u32(view, offset, id);
      return bytes;
    }
    case "set-theme-scope": {
      const entries = operation.variables.map(
        ([name, value]) => [text(name), text(value)] as const,
      );
      let size = 1 + 4 + 4 + 4;
      for (const [name, value] of entries) size += 8 + name.byteLength + value.byteLength;
      const bytes = new Uint8Array(size);
      const view = new DataView(bytes.buffer);
      bytes[0] = NATIVE_WIRE_MUTATION_TAGS.setThemeScope;
      let offset = u32(view, 1, operation.scopeId);
      offset = u32(view, offset, operation.parentScopeId);
      offset = u32(view, offset, entries.length);
      for (const [name, value] of entries) {
        for (const part of [name, value]) {
          offset = u32(view, offset, part.byteLength);
          bytes.set(part, offset);
          offset += part.byteLength;
        }
      }
      return bytes;
    }
    case "remove-theme-scope": {
      const bytes = new Uint8Array(1 + 4);
      bytes[0] = NATIVE_WIRE_MUTATION_TAGS.removeThemeScope;
      u32(new DataView(bytes.buffer), 1, operation.scopeId);
      return bytes;
    }
    default:
      return unreachable(operation);
  }
}

function readIds(view: DataView, offset: number): { ids: number[]; offset: number } {
  const count = readU32(view, offset);
  if (count > PROGRAM_LIMITS.programs) invalid("program id list exceeds its limit");
  const ids: number[] = [];
  let at = offset + 4;
  for (let index = 0; index < count; index += 1) {
    ids.push(readU32(view, at));
    at += 4;
  }
  return { ids, offset: at };
}

export function readProgramOperation(
  view: DataView,
  payloadOffset: number,
  tag: number,
): { readonly operation: ProgramMutation; readonly offset: number } {
  switch (tag) {
    case NATIVE_WIRE_MUTATION_TAGS.registerPrograms: {
      const count = readU32(view, payloadOffset);
      if (count > PROGRAM_LIMITS.programs) invalid("register-programs exceeds its packet limit");
      const programs: Uint8Array[] = [];
      let offset = payloadOffset + 4;
      for (let index = 0; index < count; index += 1) {
        const length = readU32(view, offset);
        if (length > PROGRAM_LIMITS.packetBytes) invalid("program packet size is out of bounds");
        ensureAvailable(view, offset + 4, length);
        programs.push(
          new Uint8Array(
            view.buffer.slice(view.byteOffset + offset + 4, view.byteOffset + offset + 4 + length),
          ),
        );
        offset += 4 + length;
      }
      return { operation: { kind: "register-programs", programs }, offset };
    }
    case NATIVE_WIRE_MUTATION_TAGS.attachPrograms: {
      const handle = readHandle(view, payloadOffset);
      const list = readIds(view, payloadOffset + HANDLE_BYTES);
      return {
        operation: {
          kind: "attach-programs",
          handle,
          programIds: list.ids,
          themeScopeId: readU32(view, list.offset),
        },
        offset: list.offset + 4,
      };
    }
    case NATIVE_WIRE_MUTATION_TAGS.retirePrograms: {
      const list = readIds(view, payloadOffset);
      return { operation: { kind: "retire-programs", programIds: list.ids }, offset: list.offset };
    }
    case NATIVE_WIRE_MUTATION_TAGS.setThemeScope: {
      const scopeId = readU32(view, payloadOffset);
      const parentScopeId = readU32(view, payloadOffset + 4);
      const count = readU32(view, payloadOffset + 8);
      if (count > PROGRAM_LIMITS.variables) invalid("theme scope variable list exceeds its limit");
      const variables: [string, string][] = [];
      let offset = payloadOffset + 12;
      for (let index = 0; index < count; index += 1) {
        const name = readText(view, offset, PROGRAM_LIMITS.textBytes);
        const value = readText(view, name.offset, PROGRAM_LIMITS.textBytes);
        variables.push([name.value, value.value]);
        offset = value.offset;
      }
      return { operation: { kind: "set-theme-scope", scopeId, parentScopeId, variables }, offset };
    }
    case NATIVE_WIRE_MUTATION_TAGS.removeThemeScope:
      return {
        operation: { kind: "remove-theme-scope", scopeId: readU32(view, payloadOffset) },
        offset: payloadOffset + 4,
      };
    default:
      return invalid(`program operation tag ${tag} is unknown`);
  }
}
