import { describe, expect, it } from "vitest";

import type {
  InputInteractionArtifactSnapshot,
  NativeInteractionEvidence,
} from "../../src/host/index.ts";
import type { InteractionTarget } from "../../src/core/interaction-events.ts";
import { HitTester } from "../../src/core/interaction-pointer.ts";
import { createDirectScroll } from "../../src/direct-scroll.ts";
import { absoluteArtifacts } from "../../src/host/absolute-artifacts.ts";
import type { GeometryFrame, StoredPlacement } from "../../src/host/geometry-frames.ts";
import {
  validateNativeEvidence,
  type InteractionHitRecord,
} from "../../src/host/native-interaction-evidence.ts";
import { projectNativeEvidence } from "../../src/host/native-interaction-projection.ts";
import { PlacementItems, isStored } from "../../src/host/placement-items.ts";
import {
  geometryOf,
  type HitRegionRecord,
  type PlacementList,
} from "../../src/host/placement-list.ts";
import { patchStep } from "../../src/runtime/array-patch.ts";
import {
  artifacts as baseArtifacts,
  evidence as baseEvidence,
  identity,
} from "./native-interaction-fixtures.ts";
import {
  VIEWPORT,
  WITNESS,
  commitOf,
  portFrame,
  random,
  storedPlacement,
} from "./stored-geometry-fixtures.ts";
import { omitUndefined } from "../../src/runtime/optional.ts";
import { hitRegionsOf } from "../support/hit-regions.ts";

interface Node {
  readonly id: number;
  readonly parent: number;
  readonly target: InteractionTarget;
  readonly placement: StoredPlacement;
  readonly region: InteractionHitRecord;
  readonly geometryRegion: HitRegionRecord;
}

interface Shape {
  readonly visible?: boolean;
  readonly focusable?: boolean;
  readonly disabled?: boolean;
  readonly generation?: number;
  readonly row?: number;
  /** The rows its content takes: more than it shows makes it a scroll owner. */
  readonly content?: number;
  /** The frame it stands in, and the one it opens; neither changes while it lives. */
  readonly frame?: number;
  readonly port?: number;
  /** Content of a dialog that no scope claims: a commit that shows it is refused. */
  readonly modal?: boolean;
}

const ROOT = 1;
const ref = (node: number, generation: number) =>
  Object.freeze({ node: `${node}`, generation: `${generation}`, nativeNode: `${1_000 + node}` });

function nodeOf(id: number, parent: number, shape: Shape): Node {
  const { visible = true, focusable = false, disabled = false, generation = 1 } = shape;
  const { port = 0, frame = 0, content = 1, modal = false } = shape;
  const height = port === 0 ? 1 : id === ROOT ? 24 : 4;
  const rect = Object.freeze({ column: 0, row: shape.row ?? 0, width: 9, height });
  const owner = parent === 0 ? null : `${parent}`;
  const names = ref(id, generation);
  const place = Object.freeze({ placement: names.nativeNode, owner: names.nativeNode });
  const witness = identity(BigInt(id), BigInt(generation));
  return {
    id,
    parent,
    target: Object.freeze({
      nodeId: BigInt(id),
      parentId: parent === 0 ? null : BigInt(parent),
      layer: modal ? "modal" : "content",
      visible: true,
      pointerEvents: "auto",
      focusable,
      disabled,
    }),
    placement: storedPlacement(id, 0, {
      ...names,
      owner,
      nativeOwner: owner === null ? null : `${1_000 + parent}`,
      rect,
      contentRect: rect,
      localClip: visible ? "everywhere" : null,
      scrollExtent: Object.freeze({ width: 9, height: content }),
      frame,
      portFrame: port,
    }),
    region: Object.freeze({ target: witness, owner: witness, place, paintOrder: id }),
    geometryRegion: Object.freeze({ target: names, owner: names, place, paintOrder: id }),
  };
}

interface Published {
  readonly artifacts: InputInteractionArtifactSnapshot;
  readonly evidence: NativeInteractionEvidence;
  readonly list: PlacementList;
}

/**
 * One scene whose nodes come, go, move and change and whose boxes scroll; its records stay until
 * their node changes, and the frames say where they are.
 */
class Scene {
  readonly #next: () => number;
  #nodes: readonly Node[] = [nodeOf(ROOT, 0, { content: 90, port: 1 })];
  #items = PlacementItems.of(Object.freeze(this.#nodes.map((node) => node.placement)));
  /** By frame number; that of a box that left stays and holds nothing. */
  #frames: readonly GeometryFrame[] = [VIEWPORT, VIEWPORT];
  #offsets: readonly number[] = [0, 0];
  #list: PlacementList | undefined;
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
      content: this.#next() < 0.7 ? 12 : 1,
    };
  }

  step(): void {
    if (this.#next() < 0.6) this.#edit();
    const scrolled = this.#pick(this.#offsets.length);
    const rows = this.#pick(8);
    this.#offsets = this.#offsets.map((offset, at) => (at === scrolled ? rows : offset));
    this.#frames = this.#framesNow();
    this.#list = commitOf(this.#items, this.#frames, this.#list?.places);
  }

  #framesNow(): readonly GeometryFrame[] {
    const frames = [...this.#frames];
    for (const record of this.#items.toArray()) {
      if (!isStored(record) || record.portFrame === 0) continue;
      const offset = this.#offsets[record.portFrame] ?? 0;
      frames[record.portFrame] = portFrame(record, offset);
    }
    return frames;
  }

  /** What a node is when it comes: now and then modal and under the edge of the root, which a scroll may pass. */
  #newShape(): Shape {
    const shape = this.#shape();
    return this.#next() < 0.97 ? shape : { ...shape, modal: true, row: 26 + this.#pick(6) };
  }

  /** A box at the end of the frames, or `undefined` for a node that opens none. */
  #port(): number | undefined {
    if (this.#next() > 0.15) return undefined;
    this.#frames = [...this.#frames, VIEWPORT];
    this.#offsets = [...this.#offsets, 0];
    return this.#frames.length - 1;
  }

  #edit(): void {
    const changed = new Map<number, Node>();
    const removed = new Set<number>();
    let nodes = [...this.#nodes];
    for (let edit = this.#pick(4); edit > 0; edit -= 1) {
      const at = 1 + this.#pick(nodes.length - 1);
      const node = nodes[at];
      const roll = this.#next();
      if (node === undefined || roll < 0.5) {
        this.#last += 1;
        const parent = nodes[this.#pick(Math.min(at, nodes.length))] ?? this.#nodes[0];
        if (parent === undefined) throw new Error("the scene has no root");
        const { frame, portFrame: opened } = parent.placement;
        const port = this.#port();
        const shape = { ...this.#newShape(), frame: opened === 0 ? frame : opened };
        const added = nodeOf(
          this.#last,
          parent.id,
          port === undefined ? shape : { ...shape, port },
        );
        nodes.splice(at, 0, added);
      } else if (roll < 0.65) {
        removed.add(node.id);
        for (const other of nodes) if (removed.has(other.parent)) removed.add(other.id);
        nodes = nodes.filter(({ id }) => !removed.has(id));
      } else if (!changed.has(node.id) && this.#placed.includes(node.id)) {
        const generation = Number(node.placement.generation) + Number(roll > 0.95);
        const { frame, portFrame: port } = node.placement;
        const modal = node.target.layer === "modal";
        const shape = modal ? { visible: true, row: 26 + this.#pick(6) } : this.#shape();
        const next = nodeOf(node.id, node.parent, { ...shape, modal, generation, frame, port });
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
    this.#items = this.#items.revised(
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
    const list = this.#list;
    if (list === undefined) throw new Error("the scene made no step");
    return {
      list,
      artifacts: {
        ...baseArtifacts(),
        targets,
        focusOrder,
        focusScopes: [{ id: "root", nodeIds: focusOrder }],
        hitRegions: [],
        parents: targets.map(({ nodeId, parentId }) => ({ childId: nodeId, parentId })),
      },
      evidence: {
        ...base,
        targets: nodes.map(({ region }) => region.target),
        hitRegions: nodes.map(({ region }) => region),
        commit: {
          ...base.commit,
          geometry: geometryOf(
            { geometryHash: "1", witness: WITNESS },
            list,
            nodes.map(({ geometryRegion }) => geometryRegion),
          ),
        },
      },
    };
  }
}

function projected(snapshot: InputInteractionArtifactSnapshot, native: NativeInteractionEvidence) {
  const checked = validateNativeEvidence(snapshot, native, "1");
  return checked.ok ? projectNativeEvidence(snapshot, native, "1", checked.value) : checked.error;
}

/** As a frame does: the producer's snapshot is projected, and the host's copy of that again. */
function publish({ artifacts, evidence }: Omit<Published, "list">) {
  const first = projected(artifacts, evidence);
  return "code" in first ? [first] : [first, projected(first, evidence)];
}

type Outcome = ReturnType<typeof publish>;

const isPatched = ([first]: Outcome): boolean =>
  first !== undefined && "targets" in first && patchStep(first.hitRegions) !== undefined;

const isRefused = ([first]: Outcome): boolean => first !== undefined && "code" in first;

/** How many commits that only scrolled were refused where the one before was not. */
const refusedByScroll = (published: readonly Published[], outcomes: readonly Outcome[]): number =>
  outcomes.filter((outcome, at) => {
    const before = outcomes[at - 1];
    return (
      isRefused(outcome) &&
      before !== undefined &&
      !isRefused(before) &&
      published[at - 1]?.list.items === published[at]?.list.items
    );
  }).length;

/** What applications read of an outcome: the snapshots with absolute hit regions. */
const readBy = (outcome: Outcome) =>
  outcome.map((result) => ("code" in result ? result : { ...absoluteArtifacts(result) }));

/** The same commit as a session without packed geometry tells it: every position is absolute. */
function asObjects({ artifacts, evidence, list }: Published): Omit<Published, "list"> {
  const { geometry } = evidence.commit;
  if (geometry === undefined) throw new Error("the commit has no geometry");
  const hitRegions = evidence.hitRegions?.map((region) => {
    if (!("place" in region)) return region;
    const { place, ...facts } = region;
    return { ...facts, ...list.places.boxOf(place), scrollOffset: { column: 0, row: 0 } };
  });
  return {
    artifacts: structuredClone(artifacts),
    evidence: omitUndefined({
      ...evidence,
      hitRegions,
      commit: omitUndefined({ ...evidence.commit, geometry: structuredClone({ ...geometry }) }),
    }),
  };
}

/** The commits of a few scenes in a row. */
const frames = (): readonly Published[] =>
  [1, 2, 3, 4, 5, 6].flatMap((seed) => {
    const scene = new Scene(seed);
    return Array.from({ length: 200 }, () => {
      scene.step();
      return scene.published();
    });
  });

const scrolledOnly = (published: readonly Published[]): number =>
  published.filter(({ list }, at) => published[at - 1]?.list.items === list.items).length;

/** The snapshots of the commits that were not refused. */
const accepted = (published: readonly Published[]): readonly InputInteractionArtifactSnapshot[] =>
  published.flatMap(({ artifacts, evidence }) => {
    const snapshot = projected(artifacts, evidence);
    return "code" in snapshot ? [] : [snapshot];
  });

const isHit = (hit: ReturnType<HitTester["hitTest"]>): boolean => hit.ok && hit.value !== null;

const offsetsOf = (list: PlacementList): Map<string, string> =>
  new Map(list.toArray().map((entry) => [entry.nativeNode, JSON.stringify(entry.scrollOffset)]));

const changedOffsets = (
  before: ReadonlyMap<string, string>,
  after: ReadonlyMap<string, string>,
): readonly string[] =>
  [...after].flatMap(([node, offset]) =>
    before.has(node) && before.get(node) !== offset ? [node] : [],
  );

describe("evidence that differs in a few entries or only in its scroll offsets from the last", () => {
  it("is checked and projected as absolute evidence from scratch is", () => {
    const published = frames();
    // What the last commits gave is kept, so the warm pass runs alone before the cold copies.
    const warm = published.map(publish);
    const cold = published.map((frame) => publish(asObjects(frame)));

    expect(warm.map(readBy)).toEqual(cold.map(readBy));
    expect(scrolledOnly(published)).toBeGreaterThan(300);
    expect(warm.filter(isPatched).length).toBeGreaterThan(200);
    expect(warm.filter(isRefused).length).toBeGreaterThan(20);
    expect(refusedByScroll(published, warm)).toBeGreaterThan(5);
  });

  it("hits what it hits with the same regions at absolute places", () => {
    const next = random(77);
    const tester = new HitTester();
    const hits = accepted(frames()).flatMap((snapshot) => {
      const fresh = new HitTester();
      expect(tester.replace(snapshot.hitRegions, snapshot.places).ok).toBe(true);
      expect(fresh.replace(hitRegionsOf(snapshot)).ok).toBe(true);
      return Array.from({ length: 5 }, () => {
        const [column, row] = [Math.floor(next() * 12), Math.floor(next() * 26)];
        const hit = tester.hitTest(column, row);
        expect(hit).toEqual(fresh.hitTest(column, row));
        return hit;
      });
    });
    expect(hits.filter(isHit).length).toBeGreaterThan(1_000);
  });

  it("names the boxes that scrolled as a comparison of all offsets does", () => {
    const scroll = createDirectScroll({ graph: { topModal: () => undefined } });
    let offsets = new Map<string, string>();
    const named = frames().flatMap(({ evidence, list }) => {
      const now = offsetsOf(list);
      scroll.accept(omitUndefined({ geometry: evidence.commit.geometry }));
      expect(scroll.scrolled()).toEqual(changedOffsets(offsets, now));
      offsets = now;
      return scroll.scrolled();
    });
    expect(named.length).toBeGreaterThan(300);
  });
});
