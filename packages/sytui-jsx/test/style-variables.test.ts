import { describe, expect, it } from "vitest";

import {
  SliceMutationError,
  createElement,
  createStyleParameterHandle,
  setStyleParameters,
  type StyleParameterMutation,
  type StyleParameterValue,
} from "../src/index.ts";
import { HostIdentityReconciler } from "../src/host-identity.ts";

const parameter = Object.freeze({
  program: 1n,
  slotOwner: 2n,
  slotGeneration: 0,
  slotIndex: 0,
});

const colorValue: StyleParameterValue<"color"> = Object.freeze({
  kind: "color",
  red: 7,
  green: 8,
  blue: 9,
  alpha: 255,
});

describe("typed style parameter updates", () => {
  it("batches typed updates without rebuilding a class string", () => {
    const reconciler = new HostIdentityReconciler({ styleRuntime: "rust" });
    const initial = reconciler.reconcile(createElement("view", { className: "bg-(--accent)" }));
    expect(initial.batch.operations).toEqual(
      expect.arrayContaining([expect.objectContaining({ kind: "set-style-classes" })]),
    );

    const accent = createStyleParameterHandle(parameter, "color");
    const update = setStyleParameters([accent.set(colorValue)], 2n);
    expect(update.batch.operations).toEqual([
      { kind: "set-style-parameter", parameter, value: colorValue },
      { kind: "commit", transaction: 2n },
    ]);
    expect(new TextDecoder().decode(update.encoded)).not.toContain("bg-(--accent)");
  });

  it("rejects a value family mismatch before batch encoding", () => {
    const invalid: StyleParameterMutation = {
      kind: "set-style-parameter" as const,
      parameter: { parameter, kind: "color" },
      value: { kind: "integer" as const, value: 1n },
    };

    expect(() => setStyleParameters([invalid], 3n)).toThrow(SliceMutationError);
  });

  it("keeps theme and local parameter identities ordered for native precedence", () => {
    const themeParameter = createStyleParameterHandle(parameter, "color");
    const localParameter = createStyleParameterHandle(
      Object.freeze({ ...parameter, program: 2n }),
      "color",
    );
    const result = setStyleParameters(
      [themeParameter.set(colorValue), localParameter.set({ ...colorValue, red: 1 })],
      4n,
    );

    const updates = result.batch.operations.filter(
      (operation) => operation.kind === "set-style-parameter",
    );
    expect(updates).toHaveLength(2);
    expect(updates[0]).toMatchObject({ parameter: themeParameter.parameter });
    expect(updates[1]).toMatchObject({ parameter: localParameter.parameter });
  });

  it("keeps handle values type-directed at the authoring boundary", () => {
    const color = createStyleParameterHandle(parameter, "color");
    const integer = createStyleParameterHandle(
      Object.freeze({ ...parameter, program: 2n }),
      "integer",
    );
    const updates = [color.set(colorValue), integer.set({ kind: "integer", value: 2n })];
    expect(setStyleParameters(updates, 5n).batch.operations).toHaveLength(3);

    void (() => {
      // @ts-expect-error A color handle cannot accept an integer value.
      color.set({ kind: "integer", value: 1n });
    });
  });
});
