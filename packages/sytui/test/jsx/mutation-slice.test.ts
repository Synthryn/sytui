import { describe, expect, it } from "vitest";

import {
  decodeSliceMutationBatch,
  encodeSliceMutationBatch,
  SliceMutationError,
  SLICE_MUTATION_HEADER_BYTES,
  SLICE_MUTATION_MAGIC,
  SLICE_PROTOCOL_REVISION,
  SLICE_STYLE_PARAMETER_VALUE_TAGS,
  type SliceHandle,
  type SliceMutationBatch,
  type SlicePropertyValue,
} from "../../src/jsx/index.ts";
import {
  encodeStyleParameterValue,
  readStyleParameterValue,
} from "../../src/jsx/style-parameter-slice.ts";

const root: SliceHandle = { session: 1n, node: 1n, generation: 1n };
const view: SliceHandle = { session: 1n, node: 2n, generation: 1n };
const textNode: SliceHandle = { session: 1n, node: 3n, generation: 1n };

function firstFrame(): SliceMutationBatch {
  return {
    revision: SLICE_PROTOCOL_REVISION,
    operations: [
      { kind: "create-root", handle: root },
      { kind: "create-view", handle: view, parent: root },
      { kind: "create-text", handle: textNode, parent: view, text: "ready" },
      { kind: "append", parent: view, child: textNode },
      { kind: "commit", transaction: 1n },
    ],
  };
}

describe("minimal mutation protocol", () => {
  it("round-trips the first and second slice frames", () => {
    const encoded = encodeSliceMutationBatch(firstFrame());
    expect(Array.from(encoded.slice(0, SLICE_MUTATION_MAGIC.length))).toEqual([
      ...SLICE_MUTATION_MAGIC,
    ]);
    expect(decodeSliceMutationBatch(encoded)).toEqual(firstFrame());

    const secondFrame: SliceMutationBatch = {
      revision: SLICE_PROTOCOL_REVISION,
      operations: [
        { kind: "set-text", handle: textNode, text: "updated" },
        { kind: "callback-token", handle: view, token: 9n },
        { kind: "commit", transaction: 2n },
      ],
    };
    expect(decodeSliceMutationBatch(encodeSliceMutationBatch(secondFrame))).toEqual(secondFrame);
  });

  it("rejects malformed, uncommitted, and incompatible batches", () => {
    expect(() => decodeSliceMutationBatch(new Uint8Array([1, 2, 3]))).toThrowError(
      SliceMutationError,
    );
    expect(() =>
      encodeSliceMutationBatch({ revision: SLICE_PROTOCOL_REVISION, operations: [] }),
    ).toThrow(/commit-invalid/u);
    expect(() =>
      encodeSliceMutationBatch({
        revision: { major: 0, minor: SLICE_PROTOCOL_REVISION.minor + 1 },
        operations: [{ kind: "commit", transaction: 1n }],
      }),
    ).toThrow(/invalid-revision/u);
  });

  it("rejects zero identifiers and oversized text before encoding", () => {
    expect(() =>
      encodeSliceMutationBatch({
        revision: SLICE_PROTOCOL_REVISION,
        operations: [
          { kind: "create-root", handle: { ...root, node: 0n } },
          { kind: "commit", transaction: 1n },
        ],
      }),
    ).toThrow(/invalid-identifier/u);
    expect(() =>
      encodeSliceMutationBatch({
        revision: SLICE_PROTOCOL_REVISION,
        operations: [
          { kind: "set-text", handle: textNode, text: "x".repeat(65_537) },
          { kind: "commit", transaction: 1n },
        ],
      }),
    ).toThrow(/batch-limit/u);
    expect(() =>
      encodeSliceMutationBatch({
        revision: SLICE_PROTOCOL_REVISION,
        operations: [
          { kind: "set-text", handle: textNode, text: "x".repeat(40_000) },
          { kind: "set-text", handle: textNode, text: "y".repeat(40_000) },
          { kind: "commit", transaction: 1n },
        ],
      }),
    ).toThrow(/batch-limit/u);
    expect(() =>
      encodeSliceMutationBatch({
        revision: SLICE_PROTOCOL_REVISION,
        operations: [
          {
            kind: "set-property",
            handle: view,
            name: "first",
            value: { kind: "text", value: "x".repeat(40_000) },
          },
          {
            kind: "set-style",
            handle: view,
            name: "second",
            value: { kind: "text", value: "y".repeat(40_000) },
          },
          { kind: "commit", transaction: 1n },
        ],
      }),
    ).toThrow(/batch-limit/u);
  });

  it("round-trips every complete mutation operation with Rust-compatible tags", () => {
    const property: SlicePropertyValue = { kind: "integer", value: -9n };
    const operations: SliceMutationBatch["operations"] = [
      { kind: "create-root", handle: root },
      { kind: "create-view", handle: view, parent: root },
      { kind: "create-text", handle: textNode, parent: view, text: "a" },
      { kind: "set-text", handle: textNode, text: "b" },
      { kind: "append", parent: view, child: textNode },
      { kind: "callback-token", handle: view, token: 4n },
      { kind: "remove", parent: view, child: textNode },
      { kind: "delete", handle: textNode },
      { kind: "insert-before", parent: root, child: view, before: textNode },
      { kind: "set-property", handle: view, name: "count", value: property },
      { kind: "remove-property", handle: view, name: "count" },
      { kind: "set-style", handle: view, name: "color", value: { kind: "text", value: "red" } },
      { kind: "remove-style", handle: view, name: "color" },
      { kind: "insert-text", handle: textNode, offset: 2, text: "x" },
      { kind: "delete-text", handle: textNode, offset: 2, length: 1 },
      { kind: "set-style-classes", handle: view, source: "row gap-2" },
      { kind: "commit", transaction: 3n },
    ];
    const batch: SliceMutationBatch = { revision: SLICE_PROTOCOL_REVISION, operations };
    const encoded = encodeSliceMutationBatch(batch);
    expect(encoded[10]).toBe(1);
    expect(encoded[encoded.length - 9]).toBe(7);
    expect(decodeSliceMutationBatch(encoded)).toEqual(batch);
  });

  it("round-trips typed style parameter updates with a stable lifetime identity", () => {
    const parameter = { program: 1n, slotOwner: 2n, slotGeneration: 0, slotIndex: 0 };
    const batch: SliceMutationBatch = {
      revision: { major: 0, minor: 5 },
      operations: [
        {
          kind: "set-style-parameter",
          parameter,
          value: { kind: "color", red: 1, green: 2, blue: 3, alpha: 255 },
        },
        { kind: "commit", transaction: 1n },
      ],
    };
    const encoded = encodeSliceMutationBatch(batch);
    expect(Array.from(encoded, (byte) => byte.toString(16).padStart(2, "0")).join("")).toBe(
      "5359544d0000050002001101000000000000000200000000000000000000000000000005010203ff070100000000000000",
    );
    expect(decodeSliceMutationBatch(encoded)).toEqual(batch);
  });

  it("requires protocol revision 0.2 for style parameter updates", () => {
    const operation = {
      kind: "set-style-parameter" as const,
      parameter: { program: 1n, slotOwner: 2n, slotGeneration: 0, slotIndex: 0 },
      value: { kind: "color" as const, red: 1, green: 2, blue: 3, alpha: 255 },
    };
    expect(() =>
      encodeSliceMutationBatch({
        revision: { major: 0, minor: 1 },
        operations: [operation, { kind: "commit", transaction: 1n }],
      }),
    ).toThrow(/0\.2/u);

    for (const revision of [{ major: 0, minor: 2 }, SLICE_PROTOCOL_REVISION]) {
      const batch: SliceMutationBatch = {
        revision,
        operations: [operation, { kind: "commit", transaction: 1n }],
      };
      expect(decodeSliceMutationBatch(encodeSliceMutationBatch(batch))).toEqual(batch);
    }

    const encoded = encodeSliceMutationBatch({
      revision: SLICE_PROTOCOL_REVISION,
      operations: [operation, { kind: "commit", transaction: 1n }],
    });
    encoded[6] = 1;
    encoded[7] = 0;
    expect(() => decodeSliceMutationBatch(encoded)).toThrow(/0\.2/u);
  });

  it("rejects class operations in older protocol headers", () => {
    expect(() =>
      encodeSliceMutationBatch({
        revision: { major: 0, minor: 2 },
        operations: [
          { kind: "set-style-classes", handle: root, source: "row" },
          { kind: "commit", transaction: 1n },
        ],
      }),
    ).toThrow(/invalid-revision/u);
    const encoded = encodeSliceMutationBatch({
      revision: SLICE_PROTOCOL_REVISION,
      operations: [
        { kind: "set-style-classes", handle: root, source: "row" },
        { kind: "commit", transaction: 1n },
      ],
    });
    encoded[6] = 2;
    expect(() => decodeSliceMutationBatch(encoded)).toThrow(/invalid-revision/u);
  });

  it("round-trips a retained custom paint node and its explicit fallback", () => {
    const customPaint = {
      id: "charts.sparkline",
      revision: { major: 0, minor: 1 },
      payload: {
        kind: "path" as const,
        commands: [
          { kind: "move-to" as const, point: { x: 0, y: 1 } },
          { kind: "line-to" as const, point: { x: 3, y: 0 } },
        ],
        fill: { red: 1, green: 2, blue: 3, alpha: 255 },
      },
      bounds: { x: 0, y: 0, width: 4, height: 2 },
      clip: { x: 0, y: 0, width: 4, height: 2 },
      damage: { x: 0, y: 0, width: 4, height: 2 },
      semantics: { role: "graphic" as const, label: "sparkline", value: "42", description: null },
      fallback: {
        kind: "cell" as const,
        cell: { kind: "solid" as const, color: { red: 1, green: 2, blue: 3, alpha: 255 } },
      },
    };
    const batch: SliceMutationBatch = {
      revision: { major: 0, minor: 5 },
      operations: [
        { kind: "set-custom-paint", handle: view, value: customPaint },
        { kind: "commit", transaction: 1n },
      ],
    };
    const encoded = encodeSliceMutationBatch(batch);
    expect(Array.from(encoded, (byte) => byte.toString(16).padStart(2, "0")).join("")).toBe(
      "5359544d0000050002001301000000000000000200000000000000010000000000000001100000006368617274732e737061726b6c696e65000001000202000000000000000001000000010300000000000000010203ff000000000000000004000000020000000100000000000000000400000002000000000000000000000004000000020000000009000000737061726b6c696e6501020000003432000100010203ff070100000000000000",
    );
    expect(decodeSliceMutationBatch(encoded)).toEqual(batch);
    const hostile = encoded.slice();
    hostile[6] = 3;
    hostile[7] = 0;
    new DataView(hostile.buffer, hostile.byteOffset, hostile.byteLength).setUint32(
      36,
      0xffff_ffff,
      true,
    );
    expect(() => decodeSliceMutationBatch(hostile)).toThrow(/invalid-revision/u);
    expect(
      decodeSliceMutationBatch(
        encodeSliceMutationBatch({
          revision: SLICE_PROTOCOL_REVISION,
          operations: [
            { kind: "set-custom-paint", handle: view, value: null },
            { kind: "commit", transaction: 2n },
          ],
        }),
      ).operations[0],
    ).toEqual({ kind: "set-custom-paint", handle: view, value: null });

    expect(() =>
      encodeSliceMutationBatch({
        revision: SLICE_PROTOCOL_REVISION,
        operations: [
          {
            kind: "set-custom-paint",
            handle: view,
            value: { ...customPaint, id: "charts+sparkline" },
          },
          { kind: "commit", transaction: 3n },
        ],
      }),
    ).toThrow(/forbidden character/u);
    expect(() =>
      encodeSliceMutationBatch({
        revision: SLICE_PROTOCOL_REVISION,
        operations: [
          {
            kind: "set-custom-paint",
            handle: view,
            value: {
              ...customPaint,
              semantics: { ...customPaint.semantics, label: "sparkline\u0085" },
            },
          },
          { kind: "commit", transaction: 4n },
        ],
      }),
    ).toThrow(/control character/u);
    const compatible = {
      ...customPaint,
      revision: { major: 0, minor: 0 },
    };
    expect(
      decodeSliceMutationBatch(
        encodeSliceMutationBatch({
          revision: SLICE_PROTOCOL_REVISION,
          operations: [
            { kind: "set-custom-paint", handle: view, value: compatible },
            { kind: "commit", transaction: 5n },
          ],
        }),
      ).operations[0],
    ).toEqual({ kind: "set-custom-paint", handle: view, value: compatible });
    expect(() =>
      encodeSliceMutationBatch({
        revision: SLICE_PROTOCOL_REVISION,
        operations: [
          {
            kind: "set-custom-paint",
            handle: view,
            value: { ...customPaint, revision: { major: 0, minor: 2 } },
          },
          { kind: "commit", transaction: 6n },
        ],
      }),
    ).toThrow(/custom paint revision/u);
  });

  it("round-trips every typed style parameter value kind", () => {
    const parameter = { program: 1n, slotOwner: 2n, slotGeneration: 0, slotIndex: 0 };
    const values = [
      { kind: "bool", value: true },
      { kind: "integer", value: -7n },
      { kind: "fixed-point", raw: 500n, scale: 3 },
      { kind: "fraction", numerator: 16n, denominator: 9n },
      { kind: "length", value: { kind: "auto" } },
      { kind: "length", value: { kind: "fixed", value: 4 } },
      { kind: "length", value: { kind: "percent", value: 2_500 } },
      { kind: "length", value: { kind: "flex", grow: 2, shrink: 1 } },
      { kind: "color", red: 1, green: 2, blue: 3, alpha: 4 },
      { kind: "semantic-color", value: "terminal-default" },
      { kind: "semantic-color", value: "accent" },
      { kind: "semantic-color", value: { kind: "token", name: "terminal-default" } },
      { kind: "text", value: "" },
      { kind: "bytes", value: new Uint8Array([1, 2, 3]) },
      { kind: "enum", value: "center" },
    ] as const;
    const batch: SliceMutationBatch = {
      revision: SLICE_PROTOCOL_REVISION,
      operations: [
        ...values.map((value) => ({ kind: "set-style-parameter" as const, parameter, value })),
        { kind: "commit", transaction: 2n },
      ],
    };
    expect(decodeSliceMutationBatch(encodeSliceMutationBatch(batch))).toEqual(batch);
  });

  it("matches the Rust empty-text vector and rejects empty enum or token vectors", () => {
    const parameter = { program: 1n, slotOwner: 2n, slotGeneration: 0, slotIndex: 0 };
    const batch: SliceMutationBatch = {
      revision: { major: 0, minor: 5 },
      operations: [
        { kind: "set-style-parameter", parameter, value: { kind: "text", value: "" } },
        { kind: "commit", transaction: 1n },
      ],
    };
    const encoded = encodeSliceMutationBatch(batch);
    expect(Array.from(encoded, (byte) => byte.toString(16).padStart(2, "0")).join("")).toBe(
      "5359544d000005000200110100000000000000020000000000000000000000000000000700000000070100000000000000",
    );
    expect(decodeSliceMutationBatch(encoded)).toEqual(batch);

    const valueOffset = SLICE_MUTATION_HEADER_BYTES + 1 + 8 + 8 + 4 + 4;
    const emptyEnum = encoded.slice();
    emptyEnum[valueOffset] = SLICE_STYLE_PARAMETER_VALUE_TAGS.enum;
    expect(Array.from(emptyEnum, (byte) => byte.toString(16).padStart(2, "0")).join("")).toBe(
      "5359544d000005000200110100000000000000020000000000000000000000000000000900000000070100000000000000",
    );
    expect(() => decodeSliceMutationBatch(emptyEnum)).toThrow(/style parameter text/u);

    const emptyToken = new Uint8Array(encoded.byteLength + 1);
    emptyToken.set(encoded.slice(0, valueOffset + 1));
    emptyToken[valueOffset] = SLICE_STYLE_PARAMETER_VALUE_TAGS.semanticColor;
    emptyToken[valueOffset + 1] = 1;
    emptyToken.set(encoded.slice(valueOffset + 1), valueOffset + 2);
    expect(Array.from(emptyToken, (byte) => byte.toString(16).padStart(2, "0")).join("")).toBe(
      "5359544d00000500020011010000000000000002000000000000000000000000000000060100000000070100000000000000",
    );
    expect(() => decodeSliceMutationBatch(emptyToken)).toThrow(/style parameter text/u);
  });

  it("keeps enum and semantic-color text non-empty", () => {
    const parameter = { program: 1n, slotOwner: 2n, slotGeneration: 0, slotIndex: 0 };
    for (const value of [
      { kind: "enum", value: "" } as const,
      { kind: "semantic-color", value: "" } as const,
    ]) {
      expect(() => encodeStyleParameterValue(value)).toThrow(/style parameter text/u);
      expect(() =>
        encodeSliceMutationBatch({
          revision: SLICE_PROTOCOL_REVISION,
          operations: [
            { kind: "set-style-parameter", parameter, value },
            { kind: "commit", transaction: 1n },
          ],
        }),
      ).toThrow(/style parameter text/u);
    }
    for (const bytes of [new Uint8Array([9, 0, 0, 0, 0]), new Uint8Array([6, 1, 0, 0, 0, 0])]) {
      expect(() => readStyleParameterValue(new DataView(bytes.buffer), 0)).toThrow(
        /style parameter text/u,
      );
    }
  });

  it("keeps terminal-default distinct from a same-named semantic token", () => {
    const terminalDefault = { kind: "semantic-color", value: "terminal-default" } as const;
    const legacyToken = { kind: "semantic-color", value: "accent" } as const;
    const terminalDefaultToken = {
      kind: "semantic-color",
      value: { kind: "token", name: "terminal-default" },
    } as const;
    expect(Array.from(encodeStyleParameterValue(terminalDefault))).toEqual([6, 0]);
    expect(Array.from(encodeStyleParameterValue(legacyToken))).toEqual([
      6, 1, 6, 0, 0, 0, 97, 99, 99, 101, 110, 116,
    ]);
    expect(Array.from(encodeStyleParameterValue(terminalDefaultToken))).toEqual([
      6, 1, 16, 0, 0, 0, 116, 101, 114, 109, 105, 110, 97, 108, 45, 100, 101, 102, 97, 117, 108,
      116,
    ]);

    const parameter = { program: 1n, slotOwner: 2n, slotGeneration: 0, slotIndex: 0 };
    const batch: SliceMutationBatch = {
      revision: SLICE_PROTOCOL_REVISION,
      operations: [
        { kind: "set-style-parameter", parameter, value: terminalDefault },
        {
          kind: "set-style-parameter",
          parameter: { ...parameter, program: 2n },
          value: terminalDefaultToken,
        },
        { kind: "commit", transaction: 2n },
      ],
    };
    expect(decodeSliceMutationBatch(encodeSliceMutationBatch(batch))).toEqual(batch);
  });

  it("rejects invalid complete operations before encoding", () => {
    expect(() =>
      encodeSliceMutationBatch({
        revision: SLICE_PROTOCOL_REVISION,
        operations: [
          { kind: "append", parent: root, child: root },
          { kind: "commit", transaction: 1n },
        ],
      }),
    ).toThrow(/invalid-operation/u);
    expect(() =>
      encodeSliceMutationBatch({
        revision: SLICE_PROTOCOL_REVISION,
        operations: [
          { kind: "remove", parent: root, child: root },
          { kind: "commit", transaction: 1n },
        ],
      }),
    ).toThrow(/invalid-operation/u);
    expect(() =>
      encodeSliceMutationBatch({
        revision: SLICE_PROTOCOL_REVISION,
        operations: [
          { kind: "set-property", handle: root, name: "", value: { kind: "bool", value: true } },
          { kind: "commit", transaction: 1n },
        ],
      }),
    ).toThrow(/invalid-operation/u);
    expect(() =>
      encodeSliceMutationBatch({
        revision: SLICE_PROTOCOL_REVISION,
        operations: [
          { kind: "delete-text", handle: root, offset: 0, length: 0 },
          { kind: "commit", transaction: 1n },
        ],
      }),
    ).toThrow(/invalid-operation/u);
  });
});
