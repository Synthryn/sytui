import { describe, expect, it } from "vitest";

import type {
  InputInteractionArtifactSnapshot,
  NativeInteractionEvidence,
  NativeInteractionHitRegion,
} from "../../src/host/index.ts";
import type { InteractionTarget } from "../../src/core/interaction-events.ts";
import type {
  NativeGeometryHitRegion,
  NativeGeometryPlacement,
} from "../../src/host/native-geometry-model.ts";
import { validateNativeEvidence } from "../../src/host/native-interaction-evidence.ts";
import { projectNativeEvidence } from "../../src/host/native-interaction-projection.ts";
import { PlacementList, geometryOf } from "../../src/host/placement-list.ts";
import { patchStep } from "../../src/runtime/array-patch.ts";
import {
  artifacts as baseArtifacts,
  evidence as baseEvidence,
  identity,
} from "./native-interaction-fixtures.ts";

function random(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let value = Math.imul(state ^ (state >>> 15), 1 | state);
    value = (value + Math.imul(value ^ (value >>> 7), 61 | value)) ^ value;
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
}

interface Node {
  readonly id: number;
  readonly parent: number;
  readonly target: InteractionTarget;
  readonly placement: NativeGeometryPlacement;
  readonly region: NativeInteractionHitRegion;
  readonly geometryRegion: NativeGeometryHitRegion;
}

interface Shape {
  readonly visible?: boolean;
  readonly focusable?: boolean;
  readonly disabled?: boolean;
  readonly generation?: number;
  readonly row?: number;
  /** The rows its content takes: more than it shows makes it a scroll owner. */
  readonly content?: number;
}

const ROOT = 1;
const ref = (node: number, generation: number) =>
  Object.freeze({ node: `${node}`, generation: `${generation}`, nativeNode: `${1_000 + node}` });

function nodeOf(id: number, parent: number, shape: Shape): Node {
  const { visible = true, focusable = false, disabled = false, generation = 1 } = shape;
  const rect = Object.freeze({ column: 0, row: shape.row ?? 0, width: 9, height: 1 });
  const offset = Object.freeze({ columns: 0, rows: 0 });
  const owner = parent === 0 ? null : `${parent}`;
  const geometryRegion = Object.freeze({
    target: ref(id, generation),
    owner: ref(id, generation),
    rect,
    clipRect: rect,
    ownerSpan: null,
    scrollOffset: offset,
    visible,
    paintOrder: id,
  });
  const witness = identity(BigInt(id), BigInt(generation));
  return {
    id,
    parent,
    target: Object.freeze({
      nodeId: BigInt(id),
      parentId: parent === 0 ? null : BigInt(parent),
      layer: "content",
      visible: true,
      pointerEvents: "auto",
      focusable,
      disabled,
    }),
    placement: Object.freeze({
      ...ref(id, generation),
      owner,
      nativeOwner: owner === null ? null : `${1_000 + parent}`,
      rect,
      contentRect: rect,
      clippedRect: visible ? rect : null,
      scrollExtent: Object.freeze({ width: 9, height: shape.content ?? 1 }),
      scrollOffset: offset,
      visible,
      isOverlay: false,
      zIndex: 0,
      sourceOrder: id,
    }),
    region: Object.freeze({ target: witness, owner: witness, rect, visible, paintOrder: id }),
    geometryRegion,
  };
}

type Published = readonly [InputInteractionArtifactSnapshot, NativeInteractionEvidence];

/** One scene whose nodes come, go, move and change; its records stay until their node changes. */
class Scene {
  readonly #next: () => number;
  #nodes: readonly Node[] = [nodeOf(ROOT, 0, { content: 90 })];
  #placements = PlacementList.of(Object.freeze(this.#nodes.map((node) => node.placement)));
  #placed: readonly number[] = [ROOT];
  #last = ROOT;

  constructor(seed: number) {
    this.#next = random(seed);
    for (let at = 0; at < 40; at += 1) this.step();
  }

  #pick = (most: number): number => Math.floor(this.#next() * most);

  #shape(): Shape {
    return {
      visible: this.#next() < 0.6,
      focusable: this.#next() < 0.3,
      disabled: this.#next() < 0.1,
      row: this.#pick(40),
      content: this.#next() < 0.1 ? 5 : 1,
    };
  }

  step(): void {
    const changed = new Map<number, Node>();
    const removed = new Set<number>();
    let nodes = [...this.#nodes];
    for (let edit = this.#pick(4); edit > 0; edit -= 1) {
      const at = 1 + this.#pick(nodes.length - 1);
      const node = nodes[at];
      const roll = this.#next();
      if (node === undefined || roll < 0.5) {
        this.#last += 1;
        const parent = nodes[this.#pick(Math.min(at, nodes.length))]?.id ?? ROOT;
        nodes.splice(at, 0, nodeOf(this.#last, parent, this.#shape()));
      } else if (roll < 0.65) {
        removed.add(node.id);
        for (const other of nodes) if (removed.has(other.parent)) removed.add(other.id);
        nodes = nodes.filter(({ id }) => !removed.has(id));
      } else if (!changed.has(node.id) && this.#placed.includes(node.id)) {
        const generation = Number(node.placement.generation) + Number(roll > 0.95);
        const next = nodeOf(node.id, node.parent, { ...this.#shape(), generation });
        nodes[at] = roll < 0.85 ? { ...next, target: node.target } : next;
        changed.set(node.id, next);
      }
    }
    this.#place(nodes, changed);
    this.#nodes = nodes;
  }

  #place(nodes: readonly Node[], changed: ReadonlyMap<number, Node>): void {
    const live = new Set(nodes.map(({ id }) => id));
    const before = new Set(this.#placed);
    const added = nodes.filter(({ id }) => !before.has(id));
    const positions = this.#placed.map((id, at) => [id, at] as const);
    const start = this.#pick(this.#placed.length);
    const count = this.#pick(this.#placed.length - start);
    this.#placements = this.#placements.revised(
      count > 0 && start % 2 === 0 ? [{ start, count, columns: 0, rows: -1 }] : [],
      {
        replaced: new Map(
          positions.flatMap(([id, at]) => {
            const node = live.has(id) ? changed.get(id) : undefined;
            return node === undefined ? [] : [[at, node.placement] as const];
          }),
        ),
        removed: positions.flatMap(([id, at]) => (live.has(id) ? [] : [at])),
        added: added.map(({ placement }) => placement),
      },
    );
    this.#placed = [...this.#placed.filter((id) => live.has(id)), ...added.map(({ id }) => id)];
  }

  /** What a frame publishes. Sometimes a target is missing that a region still names. */
  published(): Published {
    const nodes = this.#nodes;
    const broken = this.#next() < 0.05 ? nodes.at(-1)?.id : undefined;
    const targets = nodes.filter(({ id }) => id !== broken).map(({ target }) => target);
    const focusable = targets.filter((target) => target.focusable && !target.disabled);
    const focusOrder = focusable.map(({ nodeId }) => nodeId);
    const base = baseEvidence();
    const witness = { columns: 80, rows: 24, transaction: "1", sceneRevision: "1" };
    return [
      {
        ...baseArtifacts(),
        targets,
        focusOrder,
        focusScopes: [{ id: "root", nodeIds: focusOrder }],
        hitRegions: [],
        parents: targets.map(({ nodeId, parentId }) => ({ childId: nodeId, parentId })),
      },
      {
        ...base,
        targets: nodes.map(({ region }) => region.target),
        hitRegions: nodes.map(({ region }) => region),
        commit: {
          ...base.commit,
          geometry: geometryOf(
            { geometryHash: "1", witness: { ...witness, sessionGeneration: "1", rootEpoch: "1" } },
            this.#placements,
            nodes.map(({ geometryRegion }) => geometryRegion),
          ),
        },
      },
    ];
  }
}

function projected(snapshot: InputInteractionArtifactSnapshot, native: NativeInteractionEvidence) {
  const checked = validateNativeEvidence(snapshot, native, "1");
  return checked.ok ? projectNativeEvidence(snapshot, native, "1", checked.value) : checked.error;
}

/** As a frame does: the producer's snapshot is projected, and the host's copy of that again. */
function publish([snapshot, native]: Published) {
  const first = projected(snapshot, native);
  return "code" in first ? [first] : [first, projected(first, native)];
}

const isPatched = ([first]: ReturnType<typeof publish>): boolean =>
  first !== undefined && "targets" in first && patchStep(first.hitRegions) !== undefined;

const isRefused = ([first]: ReturnType<typeof publish>): boolean =>
  first !== undefined && "code" in first;

/** The commits of a few scenes in a row. */
const frames = (): readonly Published[] =>
  [1, 2, 3, 4, 5, 6].flatMap((seed) => {
    const scene = new Scene(seed);
    return Array.from({ length: 200 }, () => {
      scene.step();
      return scene.published();
    });
  });

describe("evidence that differs in a few entries from the last", () => {
  it("is checked and projected as from scratch while nodes come, go, move and change", () => {
    const published = frames();
    // What the last commits gave is kept, so the warm pass runs alone before the cold copies.
    const warm = published.map(publish);
    const cold = published.map((frame) => publish(structuredClone(frame)));

    expect(warm).toEqual(cold);
    expect(warm.filter(isPatched).length).toBeGreaterThan(300);
    expect(warm.filter(isRefused).length).toBeGreaterThan(20);
  });
});
