import { describe, expect, it } from "vitest";

import {
  SliceMutationError,
  createElement,
  createStyleParameterHandle,
  decodeSliceMutationBatch,
  setStyleParameters,
  type StyleParameterDescriptor,
  type StyleParameterMutation,
  type StyleParameterValue,
  type SliceMutation,
} from "../../src/jsx/index.ts";
import { HostIdentityReconciler } from "../../src/jsx/host-identity.ts";

const parameter = Object.freeze({
  program: 1n,
  slotOwner: 2n,
  slotGeneration: 0,
  slotIndex: 0,
});

const colorDescriptor = Object.freeze({
  parameter,
  schema: Object.freeze({ kind: "color" as const }),
});

const colorValue: StyleParameterValue<"color"> = Object.freeze({
  kind: "color",
  red: 7,
  green: 8,
  blue: 9,
  alpha: 255,
});

function parameterOperation(
  operations: readonly SliceMutation[],
): Extract<SliceMutation, { readonly kind: "set-style-parameter" }> {
  const operation = operations.find((candidate) => candidate.kind === "set-style-parameter");
  if (operation === undefined) throw new Error("style parameter operation missing");
  return operation;
}

function semanticColorValue(value: StyleParameterValue): StyleParameterValue<"semantic-color"> {
  if (value.kind !== "semantic-color") throw new Error("semantic color value missing");
  return value;
}

describe("typed style parameter updates", () => {
  it("batches typed updates without rebuilding a class string", () => {
    const reconciler = new HostIdentityReconciler({ styleRuntime: "rust" });
    const initial = reconciler.reconcile(createElement("view", { className: "bg-(--accent)" }));
    expect(initial.batch.operations).toEqual(
      expect.arrayContaining([expect.objectContaining({ kind: "set-style-classes" })]),
    );

    const accent = createStyleParameterHandle(colorDescriptor);
    const update = setStyleParameters([accent.set(colorValue)], 2n);
    expect(update.batch.operations).toEqual([
      { kind: "set-style-parameter", parameter, value: colorValue },
      { kind: "commit", transaction: 2n },
    ]);
    expect(new TextDecoder().decode(update.encoded)).not.toContain("bg-(--accent)");
  });

  it("rejects forged family and schema-invalid values before encoding", () => {
    const invalid: StyleParameterMutation = {
      kind: "set-style-parameter",
      parameter: colorDescriptor,
      value: { kind: "integer", value: 1n },
    };
    expect(() => setStyleParameters([invalid], 3n)).toThrow(SliceMutationError);

    const integerDescriptor: StyleParameterDescriptor = {
      parameter,
      schema: { kind: "integer", min: 0n, max: 10n },
    };
    const integer = createStyleParameterHandle(integerDescriptor);
    expect(() => setStyleParameters([integer.set({ kind: "integer", value: 11n })], 3n)).toThrow(
      SliceMutationError,
    );

    expect(() =>
      createStyleParameterHandle({
        parameter,
        schema: { kind: "text", maxBytes: 4_097 },
      }),
    ).toThrow(SliceMutationError);
  });

  it("validates fixed-point scale, length bounds, and enum vocabulary", () => {
    const fixed = createStyleParameterHandle({
      parameter,
      schema: { kind: "fixed-point", scale: 2, minRaw: -10n, maxRaw: 10n },
    });
    expect(() => fixed.set({ kind: "fixed-point", raw: 1n, scale: 3 })).toThrow(SliceMutationError);

    const length = createStyleParameterHandle({
      parameter,
      schema: { kind: "length", maxFixed: 2, maxPercent: 10, maxFlexWeight: 1 },
    });
    expect(() => length.set({ kind: "length", value: { kind: "fixed", value: 3 } })).toThrow(
      SliceMutationError,
    );

    const mode = createStyleParameterHandle({
      parameter,
      schema: { kind: "enum", values: ["off", "on"] },
    });
    expect(() => mode.set({ kind: "enum", value: "maybe" })).toThrow(SliceMutationError);
  });

  it("keeps terminal-default distinct from a same-named semantic token", () => {
    const handle = createStyleParameterHandle({
      parameter: Object.freeze({ ...parameter, program: 3n }),
      schema: { kind: "semantic-color" },
    });
    const token = { kind: "token" as const, name: "terminal-default" as const };
    const tokenMutation = handle.set({ kind: "semantic-color", value: token });
    const mutableToken: { kind: "token"; name: string } = token;
    mutableToken.name = "accent";
    const legacyMutation = handle.set({ kind: "semantic-color", value: "accent" });

    const tokenValue = semanticColorValue(tokenMutation.value);
    expect(tokenValue).toEqual({
      kind: "semantic-color",
      value: { kind: "token", name: "terminal-default" },
    });
    expect(Object.isFrozen(tokenValue)).toBe(true);
    expect(Object.isFrozen(tokenValue.value)).toBe(true);
    expect(legacyMutation.value).toEqual({ kind: "semantic-color", value: "accent" });

    const terminalDefaultValue = semanticColorValue(
      handle.set({ kind: "semantic-color", value: "terminal-default" }).value,
    );
    expect(terminalDefaultValue).toEqual({
      kind: "semantic-color",
      value: "terminal-default",
    });
  });

  it("keeps theme and local parameter identities ordered for native precedence", () => {
    const themeParameter = createStyleParameterHandle(colorDescriptor);
    const localParameter = createStyleParameterHandle({
      parameter: Object.freeze({ ...parameter, program: 2n }),
      schema: { kind: "color" },
    });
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

  it("snapshots caller identities and nested values before encoding", () => {
    const mutableParameter = {
      program: 1n,
      slotOwner: 2n,
      slotGeneration: 0,
      slotIndex: 0,
    };
    const mutableSchema = { kind: "enum" as const, values: ["off", "on"] };
    const descriptor = { parameter: mutableParameter, schema: mutableSchema };
    const handle = createStyleParameterHandle(descriptor);
    const value = { kind: "enum" as const, value: "on" };
    const result = setStyleParameters([handle.set(value)], 5n);
    mutableParameter.program = 9n;
    mutableSchema.values[0] = "changed";
    value.value = "off";

    const operation = parameterOperation(result.batch.operations);
    expect(operation).toMatchObject({
      parameter: { program: 1n },
      value: { kind: "enum", value: "on" },
    });
    expect(Object.isFrozen(operation)).toBe(true);
    expect(Object.isFrozen(operation.value)).toBe(true);
    expect(Object.isFrozen(result.batch.operations)).toBe(true);
    expect(decodeSliceMutationBatch(result.encoded).operations[0]).toEqual(operation);
  });

  it("keeps handle values type-directed at the authoring boundary", () => {
    const color = createStyleParameterHandle(colorDescriptor);
    const integer = createStyleParameterHandle({
      parameter: Object.freeze({ ...parameter, program: 2n }),
      schema: { kind: "integer", min: 0n, max: 10n },
    });
    const updates = [color.set(colorValue), integer.set({ kind: "integer", value: 2n })];
    expect(setStyleParameters(updates, 6n).batch.operations).toHaveLength(3);

    void (() => {
      // @ts-expect-error A color handle cannot accept an integer value.
      color.set({ kind: "integer", value: 1n });
    });
  });
});
