import { createAccessibilitySnapshot } from "../../src/core/index.ts";
import { describe, expect, it, vi } from "vitest";

import {
  freezeArtifactSnapshot,
  sameArtifactData,
} from "../../src/host/interaction-artifact-sharing.ts";
import type { InputInteractionArtifactSnapshot } from "../../src/host/index.ts";
import { artifacts, target } from "./native-interaction-fixtures.ts";

function withAccessibility(
  base: InputInteractionArtifactSnapshot,
  names: readonly string[],
  revision: bigint,
  previous?: InputInteractionArtifactSnapshot,
): InputInteractionArtifactSnapshot {
  const result = createAccessibilitySnapshot({
    focusedNodeId: null,
    fullResync: true,
    nodes: names.map((name, index) => ({
      id: BigInt(index + 1),
      name,
      parentId: null,
      role: "button" as const,
      state: Object.freeze({ checked: null, disabled: false, expanded: null, selected: false }),
    })),
    ...(previous === undefined ? {} : { previousSnapshot: previous.accessibility }),
    revision,
    sessionGeneration: 1n,
  });
  if (!result.ok) throw new Error(result.error.code);
  return { ...base, accessibility: result.value, sceneRevision: revision.toString(10) };
}

describe("sameArtifactData", () => {
  it("compares own data against deep-frozen data without running accessors", () => {
    const frozen = freezeArtifactSnapshot(artifacts()).targets;
    expect(sameArtifactData(structuredClone(frozen), frozen)).toBe(true);
    const changed = structuredClone(frozen);
    Object.assign(changed, { 0: { ...changed[0], nodeId: 99n } });
    expect(sameArtifactData(changed, frozen)).toBe(false);
    const getter = vi.fn<() => unknown>(() => frozen[0]);
    const accessor = structuredClone(frozen);
    Object.defineProperty(accessor, 0, { get: getter });
    expect(sameArtifactData(accessor, frozen)).toBe(false);
    expect(getter).not.toHaveBeenCalled();
  });
});

describe("artifact publication sharing", () => {
  it("equals the full freeze and reuses unchanged items, arrays and accessibility records", () => {
    const first = freezeArtifactSnapshot(withAccessibility(artifacts(), ["a", "b"], 1n));
    const nextSource = withAccessibility(artifacts(), ["a", "c"], 2n, first);
    const shared = freezeArtifactSnapshot(nextSource, first);
    const full = freezeArtifactSnapshot(nextSource);

    expect(shared).toEqual(full);
    expect(Object.isFrozen(shared.accessibility.nodes)).toBe(true);
    expect(shared.targets).toBe(first.targets);
    expect(shared.hitRegions).toBe(first.hitRegions);
    expect(shared.focusOrder).toBe(first.focusOrder);
    expect(shared.accessibility.nodes[0]).toBe(first.accessibility.nodes[0]);
    expect(shared.accessibility.nodes[1]).not.toBe(first.accessibility.nodes[1]);
    expect(shared.accessibility.nodes[1]?.name).toBe("c");
  });

  it("moves a keyed item without copying it and freezes what is new", () => {
    const first = freezeArtifactSnapshot(artifacts());
    const source = artifacts();
    const moved = { ...source, targets: [target(3n), ...source.targets] };
    const shared = freezeArtifactSnapshot(moved, first);

    expect(shared).toEqual(freezeArtifactSnapshot(moved));
    expect(shared.targets[1]).toBe(first.targets[0]);
    expect(shared.targets[2]).toBe(first.targets[1]);
    expect(Object.isFrozen(shared.targets[0])).toBe(true);
    expect(Object.isFrozen(shared.targets)).toBe(true);
  });

  it("never aliases a mutable caller object into the frozen result", () => {
    const first = freezeArtifactSnapshot(artifacts());
    const source = artifacts();
    const changed = { ...source, focusOrder: [2n, 1n] };
    const shared = freezeArtifactSnapshot(changed, first);

    expect(shared.focusOrder).toEqual([2n, 1n]);
    expect(shared.focusOrder).not.toBe(changed.focusOrder);
    expect(Object.isFrozen(shared.focusOrder)).toBe(true);
  });

  it("adopts the frozen JSON records of the core projection instead of copying them", () => {
    const source = withAccessibility(artifacts(), ["a", "b"], 1n);
    const frozen = freezeArtifactSnapshot(source);

    expect(frozen.accessibility.nodes[0]).toBe(source.accessibility.nodes[0]);
    expect(frozen.accessibility.textualProjection[1]).toBe(
      source.accessibility.textualProjection[1],
    );
    expect(frozen).toEqual(freezeArtifactSnapshot(structuredClone(source)));
  });

  it("still copies accessibility records the caller can mutate", () => {
    const source = withAccessibility(artifacts(), ["a"], 1n);
    const mutable = structuredClone(source.accessibility.nodes);
    const frozen = freezeArtifactSnapshot({
      ...source,
      accessibility: { ...source.accessibility, nodes: mutable },
    });

    expect(frozen.accessibility.nodes[0]).not.toBe(mutable[0]);
    expect(Object.isFrozen(frozen.accessibility.nodes[0])).toBe(true);
    mutable.forEach((node) => Reflect.set(node, "name", "changed"));
    expect(frozen.accessibility.nodes[0]?.name).toBe("a");
  });
});
