import { Buffer } from "node:buffer";

import { describe, expect, it } from "vitest";

import {
  CURRENT_PROTOCOL_REVISION,
  decodeSemanticEventBatch,
  EVENT_HEADER_BYTES,
  SemanticEventDecoderError,
} from "../../src/host/event-decoder.ts";

const CANONICAL_RUST_EVENT_BATCH = Buffer.from(
  "535954450000050007000101000000000000000107000000000000000300000000000000010000000000000001040000000000000005000000456e746572000400000202000000000000000107000000000000000300000000000000010000000000000009000000000000000301040000000500000000000000ffffffff0000030300000000000000500018000404000000000000000107000000000000000300000000000000010000000000000001050500000000000000010700000000000000030000000000000001000000000000000a00000000000000060000007375626d69740006060000000000000000010b00000053595455495f4c494d495407000000626f756e64656407070000000000000007000000000000000101050000007265616479",
  "hex",
);

function u16(bytes: Uint8Array, offset: number, value: number): void {
  bytes[offset] = value & 0xff;
  bytes[offset + 1] = (value >>> 8) & 0xff;
}

function u32(bytes: Uint8Array, offset: number, value: number): void {
  bytes[offset] = value & 0xff;
  bytes[offset + 1] = (value >>> 8) & 0xff;
  bytes[offset + 2] = (value >>> 16) & 0xff;
  bytes[offset + 3] = (value >>> 24) & 0xff;
}

function oneResizeBatch(): Uint8Array {
  const bytes = new Uint8Array(EVENT_HEADER_BYTES + 1 + 8 + 4);
  bytes.set([0x53, 0x59, 0x54, 0x45]);
  u16(bytes, 4, 0);
  u16(bytes, 6, 1);
  u16(bytes, 8, 1);
  bytes[10] = 3;
  u32(bytes, 11, 1);
  u16(bytes, 19, 80);
  u16(bytes, 21, 24);
  return bytes;
}

function oneLifecycleBatch(): Uint8Array {
  const bytes = new Uint8Array(EVENT_HEADER_BYTES + 1 + 8 + 8 + 1 + 1 + 4 + 5);
  bytes.set([0x53, 0x59, 0x54, 0x45]);
  u16(bytes, 4, 0);
  u16(bytes, 6, 1);
  u16(bytes, 8, 1);
  bytes[10] = 7;
  u32(bytes, 11, 1);
  bytes[19] = 7;
  bytes[27] = 1;
  bytes[28] = 1;
  u32(bytes, 29, 5);
  bytes.set(new TextEncoder().encode("ready"), 33);
  return bytes;
}

function oneKeyBatch(minor: number, modifierBits: number): Uint8Array {
  const bytes = new Uint8Array(EVENT_HEADER_BYTES + 1 + 8 + 1 + 1 + 4 + 1 + 1 + 2 + 1);
  bytes.set([0x53, 0x59, 0x54, 0x45]);
  u16(bytes, 4, 0);
  u16(bytes, 6, minor);
  u16(bytes, 8, 1);
  bytes[10] = 1;
  u32(bytes, 11, 1);
  bytes[19] = 0;
  bytes[20] = 0;
  u32(bytes, 21, 1);
  bytes[25] = 97;
  bytes[26] = 0;
  u16(bytes, 27, modifierBits);
  bytes[29] = 0;
  return bytes;
}

describe("semantic event decoder", () => {
  it("matches the Rust canonical all-variant vector", () => {
    const decoded = decodeSemanticEventBatch(CANONICAL_RUST_EVENT_BATCH);

    expect(decoded.revision).toEqual({ major: 0, minor: 5 });
    expect(decoded.events).toHaveLength(7);
    expect(decoded.events[0]).toMatchObject({
      kind: "key",
      sequence: 1n,
      target: { session: 7n, node: 3n, generation: 1n },
      token: 4n,
      key: "Enter",
      text: null,
      modifiers: ["control"],
      modifierBits: 4,
      phase: "press",
    });
    expect(decoded.events[1]).toMatchObject({
      kind: "pointer",
      sequence: 2n,
      pointer: 9n,
      phase: "release",
      button: "primary",
      column: 4,
      row: 5,
      deltaColumn: 0,
      deltaRow: -1,
    });
    expect(decoded.events[2]).toEqual({ kind: "resize", sequence: 3n, columns: 80, rows: 24 });
    expect(decoded.events[3]).toMatchObject({ kind: "focus", sequence: 4n, focused: true });
    expect(decoded.events[4]).toMatchObject({
      kind: "command",
      sequence: 5n,
      token: 10n,
      command: "submit",
      outcome: "accepted",
    });
    expect(decoded.events[5]).toMatchObject({
      kind: "diagnostic",
      sequence: 6n,
      severity: "warning",
      code: "SYTUI_LIMIT",
      detail: "bounded",
    });
    expect(decoded.events[6]).toMatchObject({
      kind: "lifecycle",
      sequence: 7n,
      session: 7n,
      outcome: "open-completed",
      detail: "ready",
    });
  });

  it("rejects every truncated prefix before materializing an event", () => {
    const bytes = oneLifecycleBatch();
    expect(bytes).toHaveLength(38);
    expect(decodeSemanticEventBatch(bytes)).toEqual({
      revision: { major: 0, minor: 1 },
      events: [
        {
          kind: "lifecycle",
          sequence: 1n,
          session: 7n,
          outcome: "open-completed",
          detail: "ready",
        },
      ],
    });
    for (let end = 0; end < bytes.length; end += 1) {
      expect(() => decodeSemanticEventBatch(bytes.subarray(0, end))).toThrow(
        SemanticEventDecoderError,
      );
    }
  });

  it("rejects hostile wire values and narrowing inputs", () => {
    const unknown = oneResizeBatch();
    unknown[10] = 0xff;
    expect(() => decodeSemanticEventBatch(unknown)).toThrowError(/UNKNOWN_EVENT/);

    const trailing = new Uint8Array([...oneResizeBatch(), 0]);
    expect(() => decodeSemanticEventBatch(trailing)).toThrowError(/TRAILING_BYTES/);

    const future = oneResizeBatch();
    u16(future, 6, CURRENT_PROTOCOL_REVISION.minor + 1);
    expect(() => decodeSemanticEventBatch(future)).toThrowError(/REVISION_UNSUPPORTED/);

    const invalidModifier = oneResizeBatch();
    invalidModifier[10] = 1;
    expect(() => decodeSemanticEventBatch(invalidModifier)).toThrowError(SemanticEventDecoderError);

    expect(() => decodeSemanticEventBatch(new Uint8Array(EVENT_HEADER_BYTES - 1))).toThrowError(
      /TRUNCATED/,
    );
    expect(() => {
      Reflect.apply(decodeSemanticEventBatch, null, ["not bytes"]);
    }).toThrowError(/INVALID_INPUT/);
  });

  it("accepts the previous compatible protocol revision", () => {
    const legacy = oneResizeBatch();
    u16(legacy, 6, 3);

    expect(decodeSemanticEventBatch(legacy).revision).toEqual({ major: 0, minor: 3 });
  });

  it("gates extended modifier bits by protocol revision", () => {
    const current = oneKeyBatch(5, 0x30);
    expect(decodeSemanticEventBatch(current).events[0]).toMatchObject({
      kind: "key",
      modifiers: ["super", "hyper"],
      modifierBits: 0x30,
    });

    const legacy = current.slice();
    u16(legacy, 6, 4);
    expect(() => decodeSemanticEventBatch(legacy)).toThrowError(/INVALID_VALUE/);
  });

  it("applies independent text and diagnostic limits", () => {
    const lifecycle = oneLifecycleBatch();
    expect(() => decodeSemanticEventBatch(lifecycle, { maxTextBytes: 4 })).toThrowError(
      /LIMIT_EXCEEDED/,
    );
    expect(() =>
      decodeSemanticEventBatch(CANONICAL_RUST_EVENT_BATCH, { maxDiagnosticBytes: 4 }),
    ).toThrowError(/LIMIT_EXCEEDED/);
  });
});
