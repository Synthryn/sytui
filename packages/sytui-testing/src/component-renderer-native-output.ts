import type { NativeAppliedCommit } from "@sytui/host-node";

export const MAX_NATIVE_OUTPUT_BYTES = 4_194_304;

export function offsetNativeAnsiSpans(
  applied: NativeAppliedCommit,
  offset: number,
): NativeAppliedCommit {
  const spans = applied.ansiSpans;
  if (offset === 0 || spans === undefined || spans.length === 0) return applied;
  return Object.freeze({
    ...applied,
    ansiSpans: Object.freeze(
      spans.map((span) =>
        Object.freeze({ ...span, start: span.start + offset, end: span.end + offset }),
      ),
    ),
  });
}

export function concatNativeOutput(first: Uint8Array, second: Uint8Array): Uint8Array {
  const total = first.byteLength + second.byteLength;
  if (total > MAX_NATIVE_OUTPUT_BYTES) {
    throw new Error("native component output exceeded its bounded capture limit");
  }
  const output = new Uint8Array(total);
  output.set(first);
  output.set(second, first.byteLength);
  return output;
}
