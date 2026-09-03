import { SliceMutationError } from "./mutation-slice-error.ts";

const MAX_U64 = (1n << 64n) - 1n;
const U64_BYTES = 8;
const textDecoder = new TextDecoder("utf-8", { fatal: true });

export function readU8(view: DataView, offset: number): number {
  ensureAvailable(view, offset, 1);
  return view.getUint8(offset);
}

export function readU16(view: DataView, offset: number): number {
  ensureAvailable(view, offset, 2);
  return view.getUint16(offset, true);
}

export function readU32(view: DataView, offset: number): number {
  ensureAvailable(view, offset, 4);
  return view.getUint32(offset, true);
}

export function readI32(view: DataView, offset: number): number {
  ensureAvailable(view, offset, 4);
  return view.getInt32(offset, true);
}

export function readU64(view: DataView, offset: number): bigint {
  ensureAvailable(view, offset, U64_BYTES);
  const value = view.getBigUint64(offset, true);
  if (value <= 0n || value > MAX_U64) {
    throw new SliceMutationError("invalid-identifier", "identifier must be a non-zero uint64");
  }
  return value;
}

export function readText(
  view: DataView,
  offset: number,
  maximum: number,
): { readonly value: string; readonly offset: number } {
  const length = readU32(view, offset);
  if (length > maximum) {
    throw new SliceMutationError("batch-limit", "text exceeds its byte limit");
  }
  const textOffset = offset + 4;
  ensureAvailable(view, textOffset, length);
  try {
    return {
      value: textDecoder.decode(new Uint8Array(view.buffer, view.byteOffset + textOffset, length)),
      offset: textOffset + length,
    };
  } catch {
    throw new SliceMutationError("invalid-text", "text is not valid UTF-8");
  }
}

export function ensureAvailable(view: DataView, offset: number, length: number): void {
  if (offset < 0 || length < 0 || offset > view.byteLength - length) {
    throw new SliceMutationError("truncated", "mutation operation is truncated");
  }
}
