import { describe, expect, it } from "vitest";
import { DirectContextCache } from "../src/direct-style-states.ts";
import type { DirectStyleEvidence } from "../src/react/index.ts";
import { artifacts, target } from "./host/native-interaction-fixtures.ts";

const COUNT = 40;
const generationOf = (): bigint => 1n;
const idle = { hovered: null, active: null };

const evidenceOf = (value: string): DirectStyleEvidence => ({
  aria: [],
  data: [{ key: "state", value }],
  groups: [],
  peers: [],
  container: null,
});

/** A scene of `COUNT` bound nodes, plus one live node (900) that carries no binding. */
function scene() {
  const ids = Array.from({ length: COUNT }, (_, index) => BigInt(index + 1));
  return {
    ...artifacts(),
    targets: ids.map((id) => target(id)),
    focusOrder: ids,
    focusScopes: [{ id: "root", nodeIds: ids }],
    parents: [...ids, 900n].map((childId) => ({ childId, parentId: null })),
  };
}

function statesOf(
  cache: DirectContextCache,
  evidence: ReadonlyMap<bigint, DirectStyleEvidence>,
  snapshot = scene(),
) {
  const bindings = cache.bindings(snapshot, generationOf);
  return cache.styleStates(bindings, snapshot, idle, evidence, generationOf, null);
}

describe("direct style states", () => {
  const shared = evidenceOf("same");

  it("derives a changed evidence record exactly as a fresh build does", () => {
    const snapshot = scene();
    const cache = new DirectContextCache();
    const first = statesOf(
      cache,
      new Map([
        [1n, shared],
        [2n, evidenceOf("a")],
      ]),
      snapshot,
    );
    const changed = new Map([
      [1n, shared],
      [2n, evidenceOf("b")],
    ]);
    const second = statesOf(cache, changed, snapshot);
    expect(second).toEqual(statesOf(new DirectContextCache(), changed, snapshot));
    expect(second[0]).toBe(first[0]);
    expect(second[1]?.dataStates).toEqual([{ key: "state", value: "b" }]);
  });

  it("follows evidence that appears, disappears or belongs to an unbound node", () => {
    const snapshot = scene();
    const cache = new DirectContextCache();
    statesOf(cache, new Map([[1n, shared]]), snapshot);
    const steps = [
      new Map([
        [1n, shared],
        [900n, evidenceOf("loose")],
      ]),
      new Map([
        [900n, evidenceOf("loose")],
        [3n, evidenceOf("late")],
      ]),
      new Map<bigint, DirectStyleEvidence>(),
      new Map([[2n, evidenceOf("again")]]),
    ];
    for (const evidence of steps) {
      expect(statesOf(cache, evidence, snapshot)).toEqual(
        statesOf(new DirectContextCache(), evidence, snapshot),
      );
    }
  });

  it("returns the previous states when nothing they read changed", () => {
    const snapshot = scene();
    const cache = new DirectContextCache();
    const evidence = new Map([[1n, shared]]);
    const first = statesOf(cache, evidence, snapshot);
    expect(statesOf(cache, new Map(evidence), snapshot)).toBe(first);
  });
});
