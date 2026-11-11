import { describe, expect, it } from "vitest";
import {
  SLICE_PROTOCOL_REVISION,
  SliceMutationError,
  decodeSliceMutationBatch,
  encodeSliceMutationBatch,
  type SliceMutation,
} from "../../src/jsx/mutation-slice.ts";

const handle = { session: 1n, node: 7n, generation: 1n } as const;

function roundTrip(operations: SliceMutation[]): readonly SliceMutation[] {
  const encoded = encodeSliceMutationBatch({
    revision: SLICE_PROTOCOL_REVISION,
    operations: [...operations, { kind: "commit", transaction: 1n }],
  });
  return decodeSliceMutationBatch(encoded).operations.slice(0, -1);
}

describe("program and theme scope operations", () => {
  it("round-trips the five operations in order", () => {
    const operations: SliceMutation[] = [
      { kind: "register-programs", programs: [Uint8Array.of(1, 2, 3), Uint8Array.of(4)] },
      {
        kind: "set-theme-scope",
        scopeId: 3,
        parentScopeId: 0,
        variables: [
          ["--a", "red"],
          ["--b", ""],
        ],
      },
      { kind: "attach-programs", handle, programIds: [5, 6], themeScopeId: 3 },
      { kind: "attach-programs", handle, programIds: [], themeScopeId: 0 },
      { kind: "retire-programs", programIds: [5] },
      { kind: "remove-theme-scope", scopeId: 3 },
    ];
    expect(roundTrip(operations)).toEqual(operations);
  });

  it.each<[string, SliceMutation]>([
    [
      "duplicate attach ids",
      { kind: "attach-programs", handle, programIds: [1, 1], themeScopeId: 0 },
    ],
    ["zero program id", { kind: "retire-programs", programIds: [0] }],
    ["empty retire", { kind: "retire-programs", programIds: [] }],
    ["scope zero", { kind: "remove-theme-scope", scopeId: 0 }],
    ["self parent", { kind: "set-theme-scope", scopeId: 2, parentScopeId: 2, variables: [] }],
    [
      "duplicate variable",
      {
        kind: "set-theme-scope",
        scopeId: 2,
        parentScopeId: 0,
        variables: [
          ["--a", "1"],
          ["--a", "2"],
        ],
      },
    ],
    ["empty register", { kind: "register-programs", programs: [] }],
  ])("refuses %s", (_name, operation) => {
    expect(() =>
      encodeSliceMutationBatch({
        revision: SLICE_PROTOCOL_REVISION,
        operations: [operation, { kind: "commit", transaction: 1n }],
      }),
    ).toThrow(SliceMutationError);
  });
});
