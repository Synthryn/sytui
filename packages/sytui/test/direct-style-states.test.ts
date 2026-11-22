import { describe, expect, it } from "vitest";
import { DirectContextCache } from "../src/direct-style-states.ts";
import type { DirectStyleEvidence } from "../src/react/index.ts";
import { StyleEvidenceMap } from "../src/react/direct/style-evidence.ts";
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

function evidenceMap(
  entries: Iterable<readonly [bigint, DirectStyleEvidence]> = [],
): StyleEvidenceMap {
  const map = new StyleEvidenceMap();
  for (const [node, evidence] of entries) map.set(node, evidence);
  return map;
}

function statesOf(cache: DirectContextCache, evidence: StyleEvidenceMap, snapshot = scene()) {
  const bindings = cache.bindings(snapshot, generationOf);
  return cache.styleStates(bindings, snapshot, idle, evidence, generationOf, null);
}

/** One random write to `live`: delete or set a bound node, the unbound node, or a missing one. */
function randomWrite(live: StyleEvidenceMap, next: () => number, label: string): void {
  const node = BigInt([1, 2, 3, 7, 40, 900, 901].at(Math.floor(next() * 7)) ?? 1);
  if (next() >= 0.35) live.set(node, evidenceOf(label));
  else live.delete(node);
}

describe("direct style states", () => {
  const shared = evidenceOf("same");

  it("derives a changed evidence record exactly as a fresh build does", () => {
    const snapshot = scene();
    const cache = new DirectContextCache();
    const first = statesOf(
      cache,
      evidenceMap([
        [1n, shared],
        [2n, evidenceOf("a")],
      ]),
      snapshot,
    );
    const changed = evidenceMap([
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
    statesOf(cache, evidenceMap([[1n, shared]]), snapshot);
    const steps = [
      evidenceMap([
        [1n, shared],
        [900n, evidenceOf("loose")],
      ]),
      evidenceMap([
        [900n, evidenceOf("loose")],
        [3n, evidenceOf("late")],
      ]),
      evidenceMap(),
      evidenceMap([[2n, evidenceOf("again")]]),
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
    const evidence = evidenceMap([[1n, shared]]);
    const first = statesOf(cache, evidence, snapshot);
    expect(statesOf(cache, evidence, snapshot)).toBe(first);
    // A write that leaves every record as it was keeps the states the session already has.
    evidence.set(1n, shared);
    expect(statesOf(cache, evidence, snapshot)).toBe(first);
  });

  it("patches an evidence map mutated in place exactly as a fresh build derives it", () => {
    const snapshot = scene();
    const cache = new DirectContextCache();
    const live = evidenceMap([
      [1n, shared],
      [900n, evidenceOf("loose")],
    ]);
    statesOf(cache, live, snapshot);
    let seed = 11;
    const next = (): number => {
      seed = (seed * 1_664_525 + 1_013_904_223) % 4_294_967_296;
      return seed / 4_294_967_296;
    };
    for (let step = 0; step < 300; step += 1) {
      // One to three writes: a bound node, the unbound live node, or a node that does not exist.
      for (let write = 0; write < 1 + Math.floor(next() * 3); write += 1) {
        randomWrite(live, next, `v${step}-${write}`);
      }
      const patched = statesOf(cache, live, snapshot);
      expect(patched).toEqual(statesOf(new DirectContextCache(), evidenceMap(live), snapshot));
    }
  });
});
