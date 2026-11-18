import { afterEach, describe, expect, it, vi } from "vitest";

import {
  CompositeKeyRouter,
  type CompositeKeyContract,
} from "../../src/core/interaction-composite.ts";

function overlapping(count: number): CompositeKeyContract[] {
  return Array.from({ length: count }, (_unused, index) => ({
    id: `contract.${String(index).padStart(3, "0")}`,
    commandId: `command.${String(index)}`,
    sequence: [{ key: "enter" }],
  }));
}

describe("composite key inspection laziness", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("reports overlaps through the lazy accessors exactly as conflicts() does", () => {
    const router = new CompositeKeyRouter({ allowOverlapping: true });
    expect(
      router.replace([
        { id: "b", commandId: "second", sequence: [{ key: "enter" }] },
        { id: "a", commandId: "first", sequence: [{ key: "enter" }] },
        { id: "c", commandId: "third", sequence: [{ key: "enter" }, { key: "x" }] },
      ]),
    ).toMatchObject({ ok: true });

    const inspection = router.inspect();
    expect(inspection.contracts.map((contract) => contract.id)).toEqual(["a", "b", "c"]);
    expect(inspection.conflicts).toEqual([
      expect.objectContaining({ kind: "exact", contractId: "a", conflictingContractId: "b" }),
      expect.objectContaining({ kind: "prefix", contractId: "a", conflictingContractId: "c" }),
      expect.objectContaining({ kind: "prefix", contractId: "b", conflictingContractId: "c" }),
    ]);
    expect(inspection.conflicts).toBe(router.conflicts());
    expect(router.diagnostics().conflicts).toBe(router.conflicts());
    expect(router.inspect().contracts).toBe(inspection.contracts);
    expect(Object.isFrozen(inspection)).toBe(true);
    expect({ ...inspection }.conflicts).toHaveLength(3);
  });

  it("does not build the conflict list until it is read", () => {
    const contracts = overlapping(210);
    const conflictCount = (210 * 209) / 2;
    const router = new CompositeKeyRouter({ allowOverlapping: true });
    const freeze = vi.spyOn(Object, "freeze");

    expect(router.replace(contracts)).toMatchObject({ ok: true });
    const inspection = router.inspect();
    expect(inspection.contractCount).toBe(210);
    expect(router.diagnostics().allowOverlapping).toBe(true);
    // Every conflict record is frozen, so an eager build cannot stay below this.
    expect(freeze.mock.calls.length).toBeLessThan(conflictCount);

    expect(inspection.conflicts).toHaveLength(conflictCount);
    expect(freeze.mock.calls.length).toBeGreaterThan(conflictCount);
  });

  it("keeps a snapshot bound to the contracts it was taken from", () => {
    const router = new CompositeKeyRouter({ allowOverlapping: true });
    expect(router.replace(overlapping(3))).toMatchObject({ ok: true });
    const before = router.inspect();

    expect(
      router.register({ id: "later", commandId: "later", sequence: [{ key: "enter" }] }),
    ).toMatchObject({ ok: true });
    expect(before.contracts).toHaveLength(3);
    expect(before.conflicts).toHaveLength(3);
    expect(router.inspect().conflicts).toHaveLength(6);

    const registered = router.inspect();
    router.clear();
    expect(registered.contracts).toHaveLength(4);
    expect(router.inspect().contracts).toHaveLength(0);
  });

  it("still rejects an overlap when overlapping is not allowed", () => {
    const router = new CompositeKeyRouter();
    expect(router.replace(overlapping(2))).toMatchObject({
      ok: false,
      error: { code: "interaction-command-conflict" },
    });
  });
});
