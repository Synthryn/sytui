import { createAccessibilitySnapshot } from "../../src/core/accessibility.ts";
import { DEEP_FROZEN } from "../../src/core/interaction-prepared-private.ts";
import { describe, expect, it, vi } from "vitest";

import {
  artifactSharing,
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

const vouched = <Value extends object>(value: Value): Value => {
  DEEP_FROZEN.add(Object.freeze(value));
  return value;
};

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

  it("tells two vouched values apart by length, by a changed field, and by a swapped key", () => {
    const record = (fields: Record<string, unknown>) => vouched({ ...fields });
    const base = vouched([record({ a: 1, inner: vouched({ x: 1 }) }), record({ a: 2 })]);
    expect(
      sameArtifactData(
        vouched([record({ a: 1, inner: vouched({ x: 1 }) }), record({ a: 2 })]),
        base,
      ),
    ).toBe(true);
    expect(sameArtifactData(vouched([record({ a: 1, inner: vouched({ x: 1 }) })]), base)).toBe(
      false,
    );
    expect(
      sameArtifactData(
        vouched([record({ a: 1, inner: vouched({ x: 2 }) }), record({ a: 2 })]),
        base,
      ),
    ).toBe(false);
    expect(sameArtifactData(record({ a: 1, b: 2 }), record({ a: 1, c: 2 }))).toBe(false);
    expect(sameArtifactData(record({ a: 1, c: 2 }), record({ a: 1, b: 2 }))).toBe(false);
    expect(sameArtifactData(record({ a: 1 }), record({ a: 1, b: undefined }))).toBe(false);
  });
});

describe("producer objects and published artifacts", () => {
  it("keeps a publication intact when the producer mutates its object afterwards", () => {
    const item = { ...target(1n) };
    const published = freezeArtifactSnapshot({ ...artifacts(), targets: [item, target(2n)] });

    Reflect.set(item, "visible", false);

    expect(published.targets[0]).not.toBe(item);
    expect(published.targets[0]?.visible).toBe(true);
    expect(Object.isFrozen(published.targets[0])).toBe(true);
  });

  it("detects an item changed in place between two frames", () => {
    const item = { ...target(1n) };
    const source = { ...artifacts(), targets: [item, target(2n)] };
    const first = freezeArtifactSnapshot(source);

    Reflect.set(item, "disabled", true);
    const second = freezeArtifactSnapshot(source, first);

    expect(second.targets[0]?.disabled).toBe(true);
    expect(second.targets[0]).not.toBe(first.targets[0]);
    expect(first.targets[0]?.disabled).toBe(false);
    expect(second.targets[1]).toBe(first.targets[1]);
  });

  it("publishes the same item for two frames of unchanged data", () => {
    const first = freezeArtifactSnapshot(artifacts());
    const second = freezeArtifactSnapshot(artifacts(), first);

    expect(second.targets[0]).toBe(first.targets[0]);
    expect(second.bindings[0]).toBe(first.bindings[0]);
    expect(second.hitRegions[1]).toBe(first.hitRegions[1]);
    expect(second.focusScopes[0]).toBe(first.focusScopes[0]);
  });

  it("publishes a frozen plain record itself, without a copy, in every frame that carries it", () => {
    const item = target(1n);
    const first = freezeArtifactSnapshot({ ...artifacts(), targets: [item, target(2n)] });
    const second = freezeArtifactSnapshot({ ...artifacts(), targets: [item, target(2n)] }, first);
    const rebuilt = freezeArtifactSnapshot(artifacts(), second);

    expect(first.targets[0]).toBe(item);
    expect(second.targets[0]).toBe(item);
    expect(second.targets).toBe(first.targets);
    expect(rebuilt.targets[0]).toBe(item);
    expect(first).toEqual(freezeArtifactSnapshot(structuredClone(artifacts())));
  });

  it("copies what a frozen record holds that the producer can still mutate", () => {
    const nodeIds = [1n, 2n];
    const scope = Object.freeze({ id: "root", nodeIds });
    const source = { ...artifacts(), focusScopes: [scope] };
    const first = freezeArtifactSnapshot(source);

    nodeIds.reverse();
    const second = freezeArtifactSnapshot(source, first);

    expect(first.focusScopes[0]).not.toBe(scope);
    expect(first.focusScopes[0]?.nodeIds).toEqual([1n, 2n]);
    expect(Object.isFrozen(first.focusScopes[0]?.nodeIds)).toBe(true);
    expect(second.focusScopes[0]?.nodeIds).toEqual([2n, 1n]);
  });

  it("publishes a frozen record whose nested records are frozen too", () => {
    const scope = Object.freeze({ id: "root", nodeIds: Object.freeze([1n, 2n]) });
    const published = freezeArtifactSnapshot({ ...artifacts(), focusScopes: [scope] });

    expect(published.focusScopes[0]).toBe(scope);
  });

  it("takes an array it published before as is, even when it is not the previous one", () => {
    const shown = freezeArtifactSnapshot(artifacts());
    const page = { ...artifacts(), targets: [target(1n), target(2n), target(3n)] };
    const producer = freezeArtifactSnapshot(page, shown);

    const projected = freezeArtifactSnapshot({ ...producer, hitRegions: [] }, shown);

    expect(projected.targets).toBe(producer.targets);
    expect(projected.hitRegions).toEqual([]);
    expect(projected).toEqual(freezeArtifactSnapshot({ ...structuredClone(page), hitRegions: [] }));
  });

  it("copies a frozen record that is more than plain data", () => {
    const getter = vi.fn<() => boolean>(() => true);
    const accessor = Object.freeze(
      Object.defineProperty({ ...target(1n) }, "visible", { enumerable: true, get: getter }),
    );
    const proxied = new Proxy(target(1n), {});
    class Target {
      readonly nodeId = 1n;
    }
    const instance = Object.freeze(new Target());
    const hidden = Object.freeze(
      Object.defineProperty({ ...target(1n) }, "extra", { enumerable: false, value: [] }),
    );
    const holed = Array.from<bigint>({ length: 2 });
    Reflect.deleteProperty(holed, 0);
    const sparse = Object.freeze({ id: "root", nodeIds: Object.freeze(holed) });
    const items: readonly unknown[] = [accessor, proxied, instance, hidden];
    const published = freezeArtifactSnapshot(
      Object.assign(artifacts(), { focusScopes: [sparse], targets: items }),
    );

    expect(getter).not.toHaveBeenCalled();
    expect(published.targets[0]).not.toHaveProperty("visible");
    for (const [index, item] of items.entries()) {
      expect(published.targets[index]).not.toBe(item);
      expect(Object.isFrozen(published.targets[index])).toBe(true);
    }
    expect(Object.getPrototypeOf(published.targets[2])).toBe(Object.prototype);
    expect(published.targets[3]).not.toHaveProperty("extra");
    expect(published.focusScopes[0]?.nodeIds).not.toBe(sparse.nodeIds);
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

  // A producer snapshot carries no hit regions until native geometry is projected onto it, so each
  // frame's empty array meets the previous frame's projected regions.
  it("publishes one empty array for every frame whose array is empty", () => {
    const projected = freezeArtifactSnapshot(artifacts());
    const first = freezeArtifactSnapshot(
      { ...artifacts(), hitRegions: [], focusOrder: [] },
      projected,
    );
    const second = freezeArtifactSnapshot({ ...artifacts(), hitRegions: [] }, projected);

    expect(first.hitRegions).toEqual([]);
    expect(Object.isFrozen(first.hitRegions)).toBe(true);
    expect(second.hitRegions).toBe(first.hitRegions);
    expect(second.focusOrder).toBe(projected.focusOrder);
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

  it("shares the leading items of an array that diverges later, longer, shorter or changed", () => {
    const first = freezeArtifactSnapshot({ ...artifacts(), targets: [target(1n), target(2n)] });
    const changedLast = { ...target(2n), visible: false };
    for (const targets of [
      [target(1n), target(2n), target(3n)],
      [target(1n)],
      [target(1n), changedLast],
    ]) {
      const source = { ...artifacts(), targets };
      const shared = freezeArtifactSnapshot(source, first);
      expect(shared.targets).toEqual(freezeArtifactSnapshot(source).targets);
      expect(shared.targets).not.toBe(first.targets);
      expect(shared.targets[0]).toBe(first.targets[0]);
      expect(Object.isFrozen(shared.targets)).toBe(true);
    }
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

describe("a publication that differs from its base in what is out of view", () => {
  it("is the same array every frame while nothing in it changes", () => {
    const kept = vouched(target(10n));
    const producer = vouched([kept, vouched(target(20n))]);
    const shown = { ...artifacts(), targets: producer };
    const hidden = { ...target(20n), visible: false };
    const base = freezeArtifactSnapshot({ ...shown, targets: [target(10n), hidden] });
    const sharing = artifactSharing();
    const frame = () =>
      freezeArtifactSnapshot({ ...shown, targets: [...producer] }, base, sharing).targets;
    const first = frame();
    expect(first).not.toBe(base.targets);
    expect(frame()).toBe(first);
    const moved = [kept, vouched({ ...target(20n), disabled: true })] as const;
    const changed = freezeArtifactSnapshot({ ...shown, targets: moved }, base, sharing).targets;
    expect(changed).toEqual(moved);
  });
});
