import { describe, expect, it } from "vitest";
import type { InteractionTarget } from "@sytui/core";
import type {
  InputInteractionArtifactSnapshot,
  NativeInteractionEvidence,
  NativeInteractionHitRegion,
  NativeInteractionTarget,
} from "../src/index.ts";
import {
  projectNativeEvidence,
  validateNativeEvidence,
} from "../src/native-interaction-evidence.ts";
import {
  artifacts as baseArtifacts,
  evidence as baseEvidence,
  target,
} from "./native-interaction-fixtures.ts";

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
  const checked = validateNativeEvidence(snapshot, native, "1");
  return checked.ok
    ? { checked, projected: projectNativeEvidence(snapshot, native, "1", checked.value) }
    : { checked };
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
  return { reused, accepted: accepted, pairs };
}

describe("native evidence reuse", () => {
  it("validates and projects reused objects exactly as fresh ones over random commits", () => {
    const { reused, accepted, pairs } = runSequences();
    expect(pairs.map(([cached]) => cached)).toEqual(pairs.map(([, fresh]) => fresh));
    expect(reused).toBeGreaterThan(500);
    expect(accepted).toBeGreaterThan(1000);
  });
});
