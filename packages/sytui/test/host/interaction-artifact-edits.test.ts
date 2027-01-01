import { EventDispatcher, type InteractionTarget } from "../../src/core/interaction-events.ts";
import { HitTester, type HitRegion } from "../../src/core/interaction-pointer.ts";
import { describe, expect, it } from "vitest";

import { freezeArtifactSnapshot } from "../../src/host/interaction-artifact-sharing.ts";
import {
  ArtifactValidationMemo,
  validateArtifactSnapshot,
  type InputInteractionArtifactLimits,
  type InputInteractionArtifactSnapshot,
} from "../../src/host/interaction-artifacts.ts";
import { numbers } from "../support/random.ts";
import { artifacts, target } from "./native-interaction-fixtures.ts";

const limits: InputInteractionArtifactLimits = {
  maxBindings: 16,
  maxCommands: 16,
  maxRegions: 400,
  maxScopes: 4,
  maxTargets: 400,
  rootScopeId: "root",
};

interface Node {
  readonly target: InteractionTarget;
  readonly parentId: bigint | null;
  readonly region: HitRegion | undefined;
}

/** A tree whose nodes come, go, move and change; every few steps it is one no check may accept. */
function* documents(next: () => number): Generator<InputInteractionArtifactSnapshot> {
  const pick = (most: number): number => Math.floor(next() * most);
  let last = 0n;
  const added = (nodes: readonly Node[], id = (last += 1n)): Node => {
    const parentId = nodes[pick(nodes.length * 2)]?.target.nodeId ?? null;
    const region: HitRegion = {
      targetId: id,
      ownerId: next() < 0.5 && parentId !== null ? parentId : id,
      rect: { column: pick(20), row: pick(20), width: 1 + pick(6), height: 1 + pick(6) },
      layer: "content",
      paintOrder: pick(50),
      visible: true,
      pointerEvents: "auto",
    };
    return {
      target: { ...target(id), parentId, disabled: next() < 0.2 },
      parentId,
      region: next() < 0.7 ? region : undefined,
    };
  };
  const edited = (nodes: readonly Node[]): readonly Node[] => {
    const at = pick(nodes.length + 1);
    const held = nodes[at];
    const choice = next();
    if (held === undefined || choice < 0.4) return nodes.toSpliced(at, 0, added(nodes));
    const id = held.target.nodeId;
    const isLeaf = !nodes.some(({ parentId, region }) => parentId === id || region?.ownerId === id);
    // A node that goes although others name it, and one that only its own record moves.
    if (choice < 0.7) return isLeaf || next() < 0.1 ? nodes.toSpliced(at, 1) : nodes;
    if (choice < 0.8) return nodes.with(at, added(nodes.slice(0, at), id));
    if (choice < 0.83) return nodes.with(at, { ...held, parentId: id });
    if (choice < 0.85) return nodes.toSpliced(at, 0, held);
    return nodes.toSpliced(at, 1).toSpliced(pick(nodes.length), 0, held);
  };
  let nodes: readonly Node[] = [];
  for (let count = 0; count < 60; count += 1) nodes = [...nodes, added(nodes)];
  let sound = nodes;
  for (let step = 0; step < 200; step += 1) {
    let changed = nodes;
    for (let edit = pick(4); edit > 0; edit -= 1) changed = edited(changed);
    const snapshot: InputInteractionArtifactSnapshot = {
      ...artifacts(),
      bindings: [],
      focusOrder: [],
      focusScopes: [{ id: "root", nodeIds: [] }],
      targets: changed.map((node) => node.target),
      parents: changed.map((node) => ({ childId: node.target.nodeId, parentId: node.parentId })),
      hitRegions: changed.flatMap(({ region }) => region ?? []),
    };
    yield snapshot;
    if (validateArtifactSnapshot(structuredClone(snapshot), limits).ok) sound = changed;
    // Goes on from a refused document too now and then.
    nodes = next() < 0.2 ? changed : sound;
  }
}

/** What a dispatcher and a tester answer about every target and every cell. */
function answers(
  { targets, hitRegions }: InputInteractionArtifactSnapshot,
  dispatcher: EventDispatcher,
  tester: HitTester,
): unknown {
  return {
    targets: dispatcher.replaceTargets(targets),
    regions: tester.replace(hitRegions),
    found: Array.from({ length: 200 }, (_, id) => dispatcher.getTarget(BigInt(id))),
    hits: Array.from({ length: 9 * 9 }, (_, cell) =>
      tester.hitTest((cell % 9) * 3, Math.floor(cell / 9) * 3),
    ),
  };
}

describe("interaction artifacts of a document that grows and shrinks", () => {
  it("are copied, judged and registered as those of a document seen for the first time", () => {
    const verdicts: boolean[] = [];
    for (let seed = 1; seed <= 4; seed += 1) {
      const memo = new ArtifactValidationMemo();
      const dispatcher = new EventDispatcher();
      const tester = new HitTester();
      let previous: InputInteractionArtifactSnapshot | undefined;
      let step = 0;
      for (const document of documents(numbers(seed))) {
        const where = `seed ${seed}, step ${(step += 1)}`;
        const plain = structuredClone(document);
        const warm = freezeArtifactSnapshot(document, previous);
        expect(warm.targets, where).toEqual(plain.targets);
        expect(warm.parents, where).toEqual(plain.parents);
        expect(warm.hitRegions, where).toEqual(plain.hitRegions);
        const verdict = validateArtifactSnapshot(warm, limits, memo);
        expect(verdict, where).toEqual(validateArtifactSnapshot(plain, limits));
        verdicts.push(verdict.ok);
        // A refused document is never published.
        for (const accepted of [warm].filter(() => verdict.ok)) {
          expect(answers(accepted, dispatcher, tester), where).toEqual(
            answers(plain, new EventDispatcher(), new HitTester()),
          );
          previous = accepted;
        }
      }
    }
    expect(verdicts.filter((accepted) => accepted).length).toBeGreaterThan(400);
    expect(verdicts.filter((accepted) => !accepted).length).toBeGreaterThan(50);
  });
});
