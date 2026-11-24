import { Buffer } from "node:buffer";
import { NATIVE_WIRE_LIMITS } from "../spec/index.ts";
import { SliceMutationError } from "./mutation-slice-error.ts";

/** The UTF-8 size `text` encodes to (a lone surrogate becomes U+FFFD) after the same checks as encoding it, without allocating the bytes. */
export function textByteLength(text: string): number {
  if (typeof text !== "string") {
    throw new SliceMutationError("invalid-text", "text must be a string");
  }
  const length = Buffer.byteLength(text, "utf8");
  if (length > NATIVE_WIRE_LIMITS.maxTextBytes) {
    throw new SliceMutationError("batch-limit", "text exceeds its byte limit");
  }
  return length;
}
