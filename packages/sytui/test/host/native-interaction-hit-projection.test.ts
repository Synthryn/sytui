import { describe, expect, it } from "vitest";

import { DEEP_FROZEN } from "../../src/core/interaction-prepared-private.ts";
import { projectedHitRegion } from "../../src/host/native-interaction-hit-projection.ts";
import type { InteractionTarget } from "../../src/core/interaction-events.ts";
import type { HitRegion } from "../../src/core/interaction-pointer.ts";
import type { NativeInteractionHitRegion } from "../../src/host/native-interaction-evidence.ts";

const witness = (node: bigint) => Object.freeze({ session: 1n, node, generation: 1n });

const artifactTarget: InteractionTarget = Object.freeze({
  nodeId: 2n,
  parentId: 1n,
  layer: "content",
  visible: true,
  pointerEvents: "auto",
  focusable: false,
  disabled: false,
});

const nativeRegion = (row: number): NativeInteractionHitRegion =>
  Object.freeze({
    target: witness(2n),
    owner: witness(1n),
    rect: Object.freeze({ column: 0, row, width: 8, height: 1 }),
    scrollOffset: Object.freeze({ column: 0, row: 3 }),
    paintOrder: 4,
    visible: true,
  });

function project(region: NativeInteractionHitRegion, original?: HitRegion): HitRegion {
  const result = projectedHitRegion(region, witness(2n), witness(1n), original, artifactTarget);
  if ("place" in result) throw new Error("the region lost its rectangles");
  return result;
}

describe("projected hit regions", () => {
  it("publish a region built from the native record as vouched data the artifact freeze adopts", () => {
    const projected = project(nativeRegion(7));
    expect(projected).toStrictEqual({
      targetId: 2n,
      ownerId: 1n,
      rect: { column: 0, row: 7, width: 8, height: 1 },
      scrollOffset: { column: 0, row: 3 },
      layer: "content",
      paintOrder: 4,
      visible: true,
      pointerEvents: "auto",
      disabled: false,
    });
    expect(DEEP_FROZEN.has(projected)).toBe(true);
  });

  it("carries the parts of a broken region and drops them when it is whole again", () => {
    const parts = [
      { column: 4, row: 0, width: 4, height: 1 },
      { column: 0, row: 1, width: 3, height: 1 },
    ];
    const broken = project({ ...nativeRegion(7), parts });
    expect(broken.parts).toEqual(parts);
    expect(project({ ...nativeRegion(7), parts }, broken)).toBe(broken);
    expect(project(nativeRegion(7), broken)).not.toHaveProperty("parts");
  });

  it("moves a vouched published region without losing the vouch, and vouches nothing built on an unvouched one", () => {
    const published = project(nativeRegion(7));
    const moved = project(nativeRegion(6), published);
    expect(moved.rect.row).toBe(6);
    expect(DEEP_FROZEN.has(moved)).toBe(true);
    // A caller's own region is not known to be deeply frozen data, so a projection of it is not either.
    const foreign: HitRegion = Object.freeze({ ...published, rect: { ...published.rect } });
    const rebuilt = project(nativeRegion(5), foreign);
    expect(rebuilt.rect.row).toBe(5);
    expect(DEEP_FROZEN.has(rebuilt)).toBe(false);
  });
});
