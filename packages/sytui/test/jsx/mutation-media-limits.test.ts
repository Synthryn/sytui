import { describe, expect, it } from "vitest";

import {
  decodeSliceMutationBatch,
  encodeSliceMutationBatch,
  SLICE_MAX_BATCH_BYTES,
  SLICE_MAX_MEDIA_BATCH_BYTES,
  SLICE_MAX_MEDIA_BYTES,
  SLICE_MAX_TEXT_BYTES,
  SLICE_PROTOCOL_REVISION,
  type SliceHandle,
  type SliceMutation,
} from "../../src/jsx/index.ts";

const MIB = 1_048_576;
const view: SliceHandle = { session: 1n, node: 2n, generation: 1n };

function source(size: number, name = "image.source"): SliceMutation {
  return {
    kind: "set-property",
    handle: view,
    name,
    value: { kind: "bytes", value: new Uint8Array(size).fill(0xa5) },
  };
}

function batch(...operations: SliceMutation[]) {
  return {
    revision: SLICE_PROTOCOL_REVISION,
    operations: [...operations, { kind: "commit", transaction: 1n } as const],
  };
}

function firstMedia(operations: readonly SliceMutation[]): Uint8Array {
  for (const operation of operations) {
    if (operation.kind === "set-property" && operation.value.kind === "bytes") {
      return operation.value.value;
    }
  }
  throw new Error("batch carries no media property");
}

/** Re-encode the decoded batch: byte equality avoids element-wise matcher cost on MiB payloads. */
function expectRoundTrip(original: ReturnType<typeof batch>): void {
  const encoded = encodeSliceMutationBatch(original);
  const again = encodeSliceMutationBatch(decodeSliceMutationBatch(encoded));
  expect(Buffer.from(again).equals(Buffer.from(encoded))).toBe(true);
}

describe("media property limits", () => {
  it("pins the dedicated limits apart from the text limit", () => {
    expect(SLICE_MAX_MEDIA_BYTES).toBe(MIB);
    expect(SLICE_MAX_MEDIA_BATCH_BYTES).toBe(2 * MIB);
    expect(SLICE_MAX_TEXT_BYTES).toBe(65_536);
    expect(SLICE_MAX_BATCH_BYTES).toBeGreaterThan(2 * MIB);
  });

  it("round-trips a 1 MiB media property and refuses one byte more", () => {
    const encoded = encodeSliceMutationBatch(batch(source(MIB)));
    expect(encoded.byteLength).toBeGreaterThan(MIB);
    expectRoundTrip(batch(source(MIB)));
    const payload = firstMedia(decodeSliceMutationBatch(encoded).operations);
    expect([payload.byteLength, payload[0], payload[MIB - 1]]).toEqual([MIB, 0xa5, 0xa5]);
    expect(() => encodeSliceMutationBatch(batch(source(MIB + 1)))).toThrow(/batch-limit/u);
  });

  it("refuses a decoded frame whose media length prefix exceeds the property limit", () => {
    const encoded = encodeSliceMutationBatch(batch(source(16)));
    const view32 = new DataView(encoded.buffer, encoded.byteOffset, encoded.byteLength);
    // Layout: header(10) tag(1) handle(24) name(4+12) kind(1) length(4) payload.
    const lengthOffset = 10 + 1 + 24 + 4 + "image.source".length + 1;
    expect(view32.getUint32(lengthOffset, true)).toBe(16);
    view32.setUint32(lengthOffset, MIB + 1, true);
    expect(() => decodeSliceMutationBatch(encoded)).toThrow(/batch-limit/u);
  });

  it("shares the media budget across properties and keeps it separate from text", () => {
    expectRoundTrip(batch(source(MIB, "a"), source(MIB, "b")));
    expect(() =>
      encodeSliceMutationBatch(batch(source(MIB, "a"), source(MIB, "b"), source(1, "c"))),
    ).toThrow(/media exceeds its aggregate/u);
    const alt = "x".repeat(SLICE_MAX_TEXT_BYTES - "alt".length - "image.source".length);
    const mixed = batch(
      { kind: "set-property", handle: view, name: "alt", value: { kind: "text", value: alt } },
      source(MIB),
    );
    expectRoundTrip(mixed);
    expect(() =>
      encodeSliceMutationBatch(
        batch(
          {
            kind: "set-property",
            handle: view,
            name: "alt",
            value: { kind: "text", value: `${alt}x` },
          },
          source(1),
        ),
      ),
    ).toThrow(/text exceeds its aggregate/u);
  });
});
