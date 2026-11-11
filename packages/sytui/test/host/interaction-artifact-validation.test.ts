import { HitTester, type HitRegion } from "../../src/core/index.ts";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  ArtifactValidationMemo,
  validateArtifactSnapshot,
  type InputInteractionArtifactLimits,
  type InputInteractionArtifactSnapshot,
} from "../../src/host/interaction-artifacts.ts";
import { freezeArtifactSnapshot } from "../../src/host/interaction-artifact-sharing.ts";
import { artifacts, target } from "./native-interaction-fixtures.ts";

const limits: InputInteractionArtifactLimits = {
  maxBindings: 16,
  maxCommands: 16,
  maxRegions: 8,
  maxScopes: 4,
  maxTargets: 16,
  rootScopeId: "root",
};

const region = (id: bigint, owner = id, paintOrder = Number(id)): HitRegion => ({
  targetId: id,
  ownerId: owner,
  rect: { column: Number(id) * 4, row: 0, width: 4, height: 2 },
  layer: "content",
  paintOrder,
  visible: true,
  pointerEvents: "auto",
});

type Mutation = (source: InputInteractionArtifactSnapshot) => InputInteractionArtifactSnapshot;

const mutations: Readonly<Record<string, Mutation>> = {
  "adds a valid target": (source) => ({
    ...source,
    parents: [...source.parents, { childId: 3n, parentId: null }],
    targets: [...source.targets, target(3n)],
  }),
  "adds a valid hit region": (source) => ({
    ...source,
    hitRegions: [...source.hitRegions, region(3n)],
    parents: [...source.parents, { childId: 3n, parentId: null }],
    targets: [...source.targets, target(3n)],
  }),
  "moves a hit region": (source) => ({
    ...source,
    hitRegions: [{ ...region(1n), rect: { column: 20, row: 3, width: 4, height: 2 } }],
  }),
  "hit region for an unknown target": (source) => ({
    ...source,
    hitRegions: [...source.hitRegions, region(9n)],
  }),
  "hit region whose owner is not an ancestor": (source) => ({
    ...source,
    hitRegions: [region(1n, 2n)],
  }),
  "hit region with a negative paint order": (source) => ({
    ...source,
    hitRegions: [...source.hitRegions, region(1n, 1n, -1)],
  }),
  "too many hit regions": (source) => ({
    ...source,
    hitRegions: Array.from({ length: 9 }, (_, index) => region(1n, 1n, index)),
  }),
  "focus order with an unknown target": (source) => ({ ...source, focusOrder: [1n, 7n] }),
  "focus order with a duplicate": (source) => ({ ...source, focusOrder: [1n, 1n] }),
  "focus scope on a disabled target": (source) => ({
    ...source,
    targets: [{ ...target(1n), disabled: true }, target(2n)],
  }),
  "binding for an unknown target": (source) => ({
    ...source,
    bindings: source.bindings.map((binding) => ({ ...binding, targetId: 42n })),
  }),
  "duplicate target": (source) => ({
    ...source,
    targets: [...source.targets, target(2n)],
  }),
  "parent record that disagrees with its target": (source) => ({
    ...source,
    parents: [
      { childId: 1n, parentId: 2n },
      { childId: 2n, parentId: null },
    ],
  }),
  "unknown scene revision": (source) => ({ ...source, sceneRevision: "01" }),
};

function warmedMemo(): { memo: ArtifactValidationMemo; first: InputInteractionArtifactSnapshot } {
  const memo = new ArtifactValidationMemo();
  const first = freezeArtifactSnapshot(artifacts());
  expect(validateArtifactSnapshot(first, limits, memo).ok).toBe(true);
  return { memo, first };
}

describe("incremental artifact validation", () => {
  afterEach(() => vi.restoreAllMocks());

  it.each(Object.entries(mutations))(
    "reaches the full path's verdict when it %s",
    (_name, mutate) => {
      const { memo, first } = warmedMemo();
      const next = freezeArtifactSnapshot(mutate(artifacts()), first);

      const incremental = validateArtifactSnapshot(next, limits, memo);
      const full = validateArtifactSnapshot(next, limits);

      expect(incremental).toEqual(full);
      // The memo may never turn a rejected snapshot into an accepted one afterwards.
      expect(validateArtifactSnapshot(next, limits, memo)).toEqual(full);
    },
  );

  it("accepts and rejects at least one of the mutations, so the comparison is not vacuous", () => {
    const { first } = warmedMemo();
    const verdicts = Object.values(mutations).map(
      (mutate) =>
        validateArtifactSnapshot(freezeArtifactSnapshot(mutate(artifacts()), first), limits).ok,
    );
    expect(verdicts).toContain(true);
    expect(verdicts).toContain(false);
  });

  it("hands the hit tester only the regions it has not validated before", () => {
    const { memo, first } = warmedMemo();
    const replace = vi.spyOn(HitTester.prototype, "replace");
    const next = freezeArtifactSnapshot(mutations["adds a valid hit region"](artifacts()), first);

    expect(validateArtifactSnapshot(next, limits, memo).ok).toBe(true);

    expect(replace).toHaveBeenCalledTimes(1);
    expect(replace.mock.calls[0]?.[0]).toHaveLength(1);
    expect(next.hitRegions[0]).toBe(first.hitRegions[0]);
  });

  it("validates an unchanged publication without touching any registry", () => {
    const { memo, first } = warmedMemo();
    const replace = vi.spyOn(HitTester.prototype, "replace");
    const again = freezeArtifactSnapshot(artifacts(), first);

    expect(again.hitRegions).toBe(first.hitRegions);
    expect(validateArtifactSnapshot(again, limits, memo).ok).toBe(true);
    expect(replace).toHaveBeenCalledWith([]);
  });

  it("never trusts a mutable array just because it was validated once", () => {
    const memo = new ArtifactValidationMemo();
    const hitRegions: HitRegion[] = [...artifacts().hitRegions];
    const mutable = { ...artifacts(), hitRegions };
    expect(validateArtifactSnapshot(mutable, limits, memo).ok).toBe(true);
    hitRegions.push(region(9n));

    expect(validateArtifactSnapshot(mutable, limits, memo)).toEqual(
      validateArtifactSnapshot(mutable, limits),
    );
    expect(validateArtifactSnapshot(mutable, limits, memo).ok).toBe(false);
  });
});
