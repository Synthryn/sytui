import { describe, expect, it, vi } from "vitest";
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

function randomWrite(live: StyleEvidenceMap, next: () => number, label: string): void {
  const node = BigInt([1, 2, 3, 7, 40, 900, 901].at(Math.floor(next() * 7)) ?? 1);
  if (next() >= 0.35) live.set(node, evidenceOf(label));
  else live.delete(node);
}

/** Deterministic numbers in [0, 1), so a failing walk replays. */
function numbers(start: number): () => number {
  let seed = start;
  return () => {
    seed = (seed * 1_664_525 + 1_013_904_223) % 4_294_967_296;
    return seed / 4_294_967_296;
  };
}

type Scene = Omit<ReturnType<typeof scene>, "parents"> & {
  readonly parents: readonly { readonly childId: bigint; readonly parentId: bigint | null }[];
};

/** `count` bound nodes in a random tree, plus an unbound live node (`count` + 1) under node 1. */
function treeScene(count: number, next: () => number): Scene {
  const ids = Array.from({ length: count }, (_, index) => BigInt(index + 1));
  const parents = ids.map((childId, index): { childId: bigint; parentId: bigint | null } => ({
    childId,
    parentId: index === 0 ? null : (ids.at(Math.floor(next() * index)) ?? null),
  }));
  return {
    ...artifacts(),
    targets: ids.map((id) => target(id)),
    focusOrder: ids,
    focusScopes: [{ id: "root", nodeIds: ids }],
    parents: [...parents, { childId: BigInt(count + 1), parentId: 1n }],
  };
}

function pathTo(tree: Scene, node: bigint | null): bigint[] {
  const path: bigint[] = [];
  for (let at = node; at !== null;) {
    path.push(at);
    const child = at;
    at = tree.parents.find((entry) => entry.childId === child)?.parentId ?? null;
  }
  return path;
}

type Pointed = Parameters<DirectContextCache["styleStates"]>[2];

function pointed(
  tree: Scene,
  focused: bigint | null,
  hovered: bigint | null,
  active: bigint | null,
): Pointed {
  return { focused, focusVisible: true, hovered, active, focusWithin: pathTo(tree, focused) };
}

function withSelected(tree: Scene, selected: bigint | null): Scene {
  const nodes = tree.targets.map(({ nodeId }) => ({
    id: nodeId.toString(10),
    parentId: null,
    role: "listitem" as const,
    name: "",
    description: null,
    value: null,
    state: { checked: null, disabled: false, expanded: null, selected: nodeId === selected },
    relationships: [],
    actions: [],
    textRange: null,
    bounds: null,
    redacted: false,
  }));
  return { ...tree, accessibility: { ...tree.accessibility, nodes } };
}

function derive(
  cache: DirectContextCache,
  tree: Scene,
  nodes: Pointed,
  evidence: StyleEvidenceMap,
) {
  return cache.styleStates(
    cache.bindings(tree, generationOf),
    tree,
    nodes,
    evidence,
    generationOf,
    5n,
  );
}

/** Moves pointer and focus, and now and then a selection and the evidence, one step at a time. */
function* walk(tree: Scene, live: StyleEvidenceMap, next: () => number) {
  const pick = (): bigint | null =>
    next() < 0.25 ? null : BigInt(1 + Math.floor(next() * (COUNT + 1)));
  let shown = tree;
  for (let step = 0; step < 40; step += 1) {
    if (next() < 0.3) shown = withSelected(tree, pick());
    if (next() < 0.3) live.set(BigInt(1 + Math.floor(next() * COUNT)), evidenceOf(`v${step}`));
    yield { step, shown, nodes: pointed(tree, pick(), pick(), pick()) };
  }
}

/** Moves focus from node 2 to node 3 and hover to node 4 in a tree of `count` nodes. */
function moveFocusIn(count: number) {
  const flat = treeScene(count, () => 0);
  const live = evidenceMap();
  const cache = new DirectContextCache();
  derive(cache, flat, pointed(flat, 2n, null, null), live);
  const reads = vi.spyOn(live, "get");
  const states = derive(cache, flat, pointed(flat, 3n, 4n, null), live);
  return { states, derived: reads.mock.calls.length };
}

type AccessibilityNode = Scene["accessibility"]["nodes"][number];

interface Growing {
  readonly id: bigint;
  readonly target: Scene["targets"][number];
  readonly parent: Scene["parents"][number];
  readonly node: AccessibilityNode | undefined;
  /** Live, but the snapshot names no target for it, so it has no binding. */
  readonly loose: boolean;
}

/** Nodes that come and go anywhere in the tree, some without a binding, while focus and hover move. */
function* grow(live: StyleEvidenceMap, next: () => number) {
  const pick = (most: number): number => Math.floor(next() * most);
  const [selected] = withSelected(treeScene(1, next), 1n).accessibility.nodes;
  let nodes: readonly Growing[] = [];
  let last = 0n;
  const added = (): Growing => {
    last += 1n;
    return {
      id: last,
      target: target(last),
      parent: { childId: last, parentId: nodes[pick(nodes.length)]?.id ?? null },
      node: selected !== undefined && next() < 0.3 ? { ...selected, id: `${last}` } : undefined,
      loose: next() < 0.1,
    };
  };
  for (let step = 0; step < 300; step += 1) {
    for (let edit = step === 0 ? COUNT : pick(3); edit > 0; edit -= 1) {
      const at = pick(nodes.length + 1);
      const gone = nodes[at]?.id;
      const leaf = gone !== undefined && !nodes.some(({ parent }) => parent.parentId === gone);
      nodes = leaf && next() < 0.5 ? nodes.toSpliced(at, 1) : nodes.toSpliced(at, 0, added());
    }
    // Evidence may name a node that the next commits only bring, and one that is gone.
    const marked = BigInt(1 + pick(Number(last) + 2));
    if (next() < 0.5) live.set(marked, evidenceOf(`v${step}`));
    else live.delete(marked);
    const bound = nodes.filter(({ loose }) => !loose);
    const focusOrder = bound.map(({ id }) => id);
    const base = scene();
    const tree: Scene = {
      ...base,
      accessibility: { ...base.accessibility, nodes: nodes.flatMap(({ node }) => node ?? []) },
      targets: bound.map((entry) => entry.target),
      focusOrder,
      focusScopes: [{ id: "root", nodeIds: focusOrder }],
      parents: nodes.map(({ parent }) => parent),
    };
    const some = () => nodes[pick(nodes.length * 2)]?.id ?? null;
    yield { step, tree, nodes: pointed(tree, some(), some(), some()) };
  }
}

describe("nodes that come and go", () => {
  it("have the states a fresh build derives, and reading few of them", () => {
    let read = 0;
    for (let seed = 1; seed <= 8; seed += 1) {
      const live = evidenceMap();
      const cache = new DirectContextCache();
      const reads = vi.spyOn(live, "get");
      for (const { step, tree, nodes } of grow(live, numbers(seed))) {
        reads.mockClear();
        const states = derive(cache, tree, nodes, live);
        read += reads.mock.calls.length;
        expect(states, `seed ${seed}, step ${step}`).toEqual(
          derive(new DirectContextCache(), tree, nodes, evidenceMap(live)),
        );
      }
    }
    expect(read).toBeLessThan(8 * 300 * 20);
  });
});

describe("moved focus, hover and press", () => {
  it("derives random trees exactly as a fresh build does", () => {
    for (let seed = 1; seed <= 20; seed += 1) {
      const next = numbers(seed);
      const tree = treeScene(COUNT, next);
      const live = evidenceMap([[BigInt(COUNT + 1), evidenceOf("loose")]]);
      const cache = new DirectContextCache();
      for (const { step, shown, nodes } of walk(tree, live, next)) {
        expect(derive(cache, shown, nodes, live), `seed ${seed}, step ${step}`).toEqual(
          derive(new DirectContextCache(), shown, nodes, evidenceMap(live)),
        );
      }
    }
  });

  it("derives the same number of nodes for a moved focus at any tree size", () => {
    const small = moveFocusIn(100);
    const large = moveFocusIn(1_000);
    expect(large.states[1]).toMatchObject({ focus: false, focusWithin: false });
    expect(large.states[2]).toMatchObject({ focus: true, focusWithin: true });
    expect(large.states[3]).toMatchObject({ hover: true });
    expect(large.derived).toBe(small.derived);
    expect(large.derived).toBeLessThan(6);
  });
});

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
    const next = numbers(11);
    for (let step = 0; step < 300; step += 1) {
      for (let write = 0; write < 1 + Math.floor(next() * 3); write += 1) {
        randomWrite(live, next, `v${step}-${write}`);
      }
      const patched = statesOf(cache, live, snapshot);
      expect(patched).toEqual(statesOf(new DirectContextCache(), evidenceMap(live), snapshot));
    }
  });
});
