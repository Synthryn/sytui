import { describe, expect, it, vi } from "vitest";
import type { InteractionResult } from "../../src/core/interaction-shared.ts";
import { validateNativeEvidence } from "../../src/host/native-interaction-evidence.ts";
import { projectNativeEvidence } from "../../src/host/native-interaction-projection.ts";
import { artifacts, evidence, identity } from "./native-interaction-fixtures.ts";

function required<T>(value: T | undefined): T {
  if (value === undefined) throw new Error("missing fixture value");
  return value;
}

function accepted<T>(result: InteractionResult<T>): T {
  expect(result.ok).toBe(true);
  if (!result.ok) throw new Error(result.error.code);
  return result.value;
}

describe("native evidence artifact indexes", () => {
  it("indexes each immutable hit map once, keeps the first pair and isolates snapshots", () => {
    const original = artifacts();
    const first = required(original.hitRegions[0]);
    const regions = [
      { ...first, disabled: true },
      { ...first, disabled: false },
      ...original.hitRegions.slice(1),
    ];
    const snapshot = { ...original, hitRegions: regions };
    const iterator = vi.spyOn(regions, Symbol.iterator);
    const native = evidence();
    const checked = accepted(validateNativeEvidence(snapshot, native, "1"));
    expect(projectNativeEvidence(snapshot, native, "1", checked).hitRegions[0]?.disabled).toBe(
      true,
    );
    expect(projectNativeEvidence(snapshot, native, "1", checked).hitRegions[0]?.disabled).toBe(
      true,
    );
    expect(iterator).toHaveBeenCalledTimes(1);
    const replacement = { ...snapshot, hitRegions: [{ ...first, disabled: false }] };
    expect(projectNativeEvidence(replacement, native, "1", checked).hitRegions[0]?.disabled).toBe(
      false,
    );
  });

  it("rejects an unregistered target/owner pair even when both nodes are current", () => {
    const native = evidence();
    const region = required(native.hitRegions?.[0]);
    const checked = validateNativeEvidence(
      artifacts(),
      {
        ...native,
        hitRegions: [{ ...region, owner: identity(2n) }],
      },
      "1",
    );
    expect(checked).toMatchObject({
      ok: false,
      error: {
        code: "interaction-hit-test-invalid",
        operation: "interaction.native.evidence.hit-region",
        expected: ["a target/owner pair from the current TypeScript hit map"],
        received: ["1/2"],
      },
    });
  });

  it("keeps first-scope membership and rejects cross-scope candidates on a new snapshot", () => {
    const snapshot = artifacts();
    const native = {
      ...evidence(),
      focusCandidates: [
        { source: identity(1n), direction: "right" as const, target: identity(2n) },
      ],
    };
    expect(
      validateNativeEvidence(
        {
          ...snapshot,
          focusScopes: [...snapshot.focusScopes, { id: "nested", nodeIds: [2n] }],
        },
        native,
        "1",
      ).ok,
    ).toBe(true);
    const checked = validateNativeEvidence(
      {
        ...snapshot,
        focusScopes: [
          { id: "one", nodeIds: [1n] },
          { id: "two", nodeIds: [2n] },
        ],
      },
      native,
      "1",
    );
    expect(checked).toMatchObject({
      ok: false,
      error: {
        code: "interaction-focus-invalid",
        expected: ["focus candidates in one TypeScript focus scope"],
      },
    });
  });

  it.each([
    { rect: { column: 0, row: 0, width: -1, height: 1 } },
    { paintOrder: -1 },
    { scrollOffset: { column: 0.5, row: 0 } },
    {
      roundedMask: {
        bounds: { column: 0, row: 0, width: 1, height: 1 },
        depth: 0,
        shapeGeneration: "1",
        data: new Uint8Array([1]),
      },
    },
  ])("still validates every native region after caching artifacts: %j", (invalid) => {
    const snapshot = artifacts();
    const native = evidence();
    expect(validateNativeEvidence(snapshot, native, "1").ok).toBe(true);
    const region = required(native.hitRegions?.[0]);
    const checked = validateNativeEvidence(
      snapshot,
      { ...native, hitRegions: [{ ...region, ...invalid }] },
      "1",
    );
    expect(checked).toMatchObject({
      ok: false,
      error: {
        code: "interaction-hit-test-invalid",
        operation: "interaction.native.evidence.hit-region",
        expected: ["bounded native hit geometry"],
      },
    });
  });
});
