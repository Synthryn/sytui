import { describe, expect, it } from "vitest";
import type { InteractionTarget } from "../../src/core/interaction-events.ts";
import type {
  InputInteractionArtifactSnapshot,
  NativeInteractionEvidence,
  NativeInteractionHitRegion,
  NativeInteractionTarget,
} from "../../src/host/index.ts";
import { NativeEvidenceMemory } from "../../src/host/native-evidence-memory.ts";
import { validateNativeEvidence } from "../../src/host/native-interaction-evidence.ts";
import { projectNativeEvidence } from "../../src/host/native-interaction-projection.ts";
import {
  artifacts as baseArtifacts,
  evidence as baseEvidence,
  target,
} from "./native-interaction-fixtures.ts";

/** What the commits of one session leave for the next one. */
const SESSION = new NativeEvidenceMemory();

const NODES = 8;

function random(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let value = Math.imul(state ^ (state >>> 15), 1 | state);
    value = (value + Math.imul(value ^ (value >>> 7), 61 | value)) ^ value;
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
}

const identity = (node: number, generation: number): NativeInteractionTarget =>
  Object.freeze({ session: 1n, node: BigInt(node), generation: BigInt(generation) });

function region(node: number, generation: number, column: number): NativeInteractionHitRegion {
  const ref = identity(node, generation);
  return Object.freeze({
    target: ref,
    owner: ref,
    rect: Object.freeze({ column, row: 1, width: 4, height: 1 }),
    paintOrder: node,
  });
}

interface Slot {
  generation: number;
  column: number;
  region: NativeInteractionHitRegion;
  artifact: InteractionTarget;
}

function outcome<Value>(run: () => Value): { value: Value } | { error: string } {
  try {
    return { value: run() };
  } catch (cause: unknown) {
    return { error: cause instanceof Error ? cause.message : String(cause) };
  }
}

function publish(snapshot: InputInteractionArtifactSnapshot, native: NativeInteractionEvidence) {
  const checked = validateNativeEvidence(snapshot, native, "1", SESSION);
  if (!checked.ok) return { checked };
  const { byNode, ...identities } = checked.value;
  return {
    checked: { ok: true, ...identities },
    witnesses: native.targets.map(({ node }) => byNode.get(node.toString(10))),
    projected: projectNativeEvidence(snapshot, native, "1", checked.value, SESSION),
  };
}

function runSequences() {
  let reused = 0;
  const pairs: [unknown, unknown][] = [];
  let accepted = 0;
  for (let seed = 1; seed <= 60; seed += 1) {
    const next = random(seed);
    const slots = new Map<number, Slot>();
    for (let step = 1; step <= 30; step += 1) {
      for (let node = 1; node <= NODES; node += 1) {
        const slot = slots.get(node);
        const roll = next();
        if (slot === undefined) {
          if (roll < 0.7) {
            slots.set(node, {
              generation: 1,
              column: node,
              region: region(node, 1, node),
              artifact: target(BigInt(node)),
            });
          }
        } else if (roll < 0.1) {
          slots.delete(node);
        } else if (roll < 0.3) {
          slot.generation += 1;
          slot.column += 1;
          slot.region = region(node, slot.generation, slot.column);
        } else if (roll < 0.45) {
          slot.column += 1;
          slot.region = region(node, slot.generation, slot.column);
        } else if (roll < 0.6) {
          slot.artifact = target(
            BigInt(node),
            slot.artifact.layer === "modal" ? "content" : "modal",
          );
        } else {
          reused += 1;
        }
      }
      const live = [...slots.values()];
      const snapshot: InputInteractionArtifactSnapshot = {
        ...baseArtifacts(),
        focusOrder: [],
        focusScopes: [],
        hitRegions: [],
        parents: [],
        targets: live.map((slot) => slot.artifact),
      };
      const native: NativeInteractionEvidence = {
        ...baseEvidence(),
        targets: live.map((slot) => slot.region.target),
        hitRegions: live.map((slot) => slot.region),
        focusCandidates: [],
      };
      const cached = outcome(() => publish(snapshot, native));
      const fresh = outcome(() => publish(structuredClone(snapshot), structuredClone(native)));
      accepted += Number("value" in cached && cached.value.checked.ok);
      pairs.push([cached, fresh]);
    }
  }
  return { reused, accepted, pairs };
}

describe("native evidence reuse", () => {
  it("validates and projects reused objects exactly as fresh ones over random commits", () => {
    const { reused, accepted, pairs } = runSequences();
    expect(pairs.map(([cached]) => cached)).toEqual(pairs.map(([, fresh]) => fresh));
    expect(reused).toBeGreaterThan(500);
    expect(accepted).toBeGreaterThan(1000);
  });
});

function runSharedArraySequence() {
  const slots = Array.from({ length: NODES }, (_, index) => {
    const node = index + 1;
    return { region: region(node, 1, node), artifact: target(BigInt(node)) };
  });
  let targets = slots.map((slot) => slot.artifact);
  let regions = slots.map((slot) => slot.region);
  let witnesses = slots.map((slot) => slot.region.target);
  const swaps = new Map<number, () => void>([
    [
      4,
      () =>
        (targets = targets.map((entry, i) =>
          i === 2 ? target(entry.nodeId, entry.layer === "modal" ? "content" : "modal") : entry,
        )),
    ],
    [8, () => (regions = regions.map((entry, i) => (i === 3 ? region(4, 1, 48) : entry)))],
    [12, () => (witnesses = witnesses.map((entry, i) => (i === 1 ? identity(2, 1) : entry)))],
  ]);
  const inputs = [];
  for (let step = 1; step <= 24; step += 1) {
    swaps.get(step)?.();
    const snapshot: InputInteractionArtifactSnapshot = {
      ...baseArtifacts(),
      focusOrder: [],
      focusScopes: [],
      hitRegions: [],
      parents: [],
      targets,
    };
    const native: NativeInteractionEvidence = {
      ...baseEvidence(),
      targets: witnesses,
      hitRegions: regions,
      focusCandidates: [],
    };
    inputs.push({ snapshot, native });
  }
  // One entry is cached per stage, so the warm pass runs alone before the cold copies.
  const warm = inputs.map((i) => outcome(() => publish(i.snapshot, i.native)));
  const cold = inputs.map((i) =>
    outcome(() => publish(structuredClone(i.snapshot), structuredClone(i.native))),
  );
  const accepted = warm.filter((entry) => "value" in entry && entry.value.checked.ok).length;
  return { warm, cold, accepted };
}

describe("native evidence array reuse", () => {
  // A text-only commit publishes new envelopes around the previous commit's arrays; swapping one
  // array at a time must give what a cold pass over copies of the same data gives.
  it("matches a cold pass when envelopes are rebuilt around shared arrays", () => {
    const { warm, cold, accepted } = runSharedArraySequence();
    expect(warm).toEqual(cold);
    expect(accepted).toBeGreaterThan(12);
  });
});

function projectOntoPublished(overrides: Partial<NativeInteractionHitRegion>) {
  const snapshot = baseArtifacts();
  const ref = identity(1, 1);
  const native: NativeInteractionEvidence = {
    ...baseEvidence(),
    targets: [ref, identity(2, 1)],
    hitRegions: [
      { target: ref, owner: ref, rect: { column: 0, row: 0, width: 4, height: 2 }, ...overrides },
    ],
    focusCandidates: [],
  };
  const checked = validateNativeEvidence(snapshot, native, "1", SESSION);
  if (!checked.ok) throw new Error(checked.error.remedy);
  const projected = projectNativeEvidence(snapshot, native, "1", checked.value, SESSION)
    .hitRegions[0];
  return { original: snapshot.hitRegions[0], projected };
}

describe("native region over a published region", () => {
  it("keeps the published record when native geometry repeats it", () => {
    const bare = projectOntoPublished({});
    expect(bare.projected).toBe(bare.original);
    const explicit = projectOntoPublished({ paintOrder: 0, visible: true });
    expect(explicit.projected).toBe(explicit.original);
  });

  it.each<[string, Partial<NativeInteractionHitRegion>]>([
    ["a moved rect", { rect: { column: 1, row: 0, width: 4, height: 2 } }],
    ["a resized rect", { rect: { column: 0, row: 0, width: 4, height: 3 } }],
    ["an absent clip stated as null", { clipRect: null }],
    ["a clip", { clipRect: { column: 0, row: 0, width: 2, height: 2 } }],
    ["an owner span", { ownerSpan: { column: 0, row: 0, width: 4, height: 2 } }],
    ["a scroll offset", { scrollOffset: { column: 0, row: 3 } }],
    ["another paint order", { paintOrder: 7 }],
    ["hidden", { visible: false }],
  ])("publishes a new record for %s", (_, overrides) => {
    const { original, projected } = projectOntoPublished(overrides);
    expect(projected).not.toBe(original);
    expect(projected).toEqual({ ...original, ...overrides });
    expect(Object.isFrozen(projected)).toBe(true);
  });
});
