import { describe, expect, it } from "vitest";

import { HitTester, type HitRegion } from "../../src/core/interaction-pointer.ts";
import { DEEP_FROZEN } from "../../src/core/interaction-prepared-private.ts";

/** Freeze `value` all the way down and vouch for it, as the host does for a publication. */
function deepFrozen<Value>(value: Value): Value {
  if (typeof value !== "object" || value === null) return value;
  for (const child of Object.values(value)) deepFrozen(child);
  DEEP_FROZEN.add(value);
  return Object.freeze(value);
}

const region = (targetId: bigint, column = Number(targetId) * 4): HitRegion =>
  deepFrozen({
    targetId,
    ownerId: targetId,
    rect: { column, row: 0, width: 4, height: 2 },
    layer: "content",
    paintOrder: Number(targetId),
    visible: true,
    pointerEvents: "auto",
  });

const hitAt = (tester: HitTester, column: number): bigint | undefined => {
  const result = tester.hitTest(column, 0);
  return result.ok ? result.value?.targetId : undefined;
};

describe("a hit map that replaced a few regions of the last one", () => {
  it("routes the replaced regions and keeps the rest", () => {
    const regions = Array.from({ length: 40 }, (_, at) => region(BigInt(at + 1)));
    const first = deepFrozen([...regions]);
    const tester = new HitTester();
    expect(tester.replace(first).ok).toBe(true);
    expect(hitAt(tester, 4)).toBe(1n);

    // Region 3 moves from column 12 to column 200; everything else is the same record.
    const moved = region(3n, 200);
    const next = deepFrozen([...regions.slice(0, 2), moved, ...regions.slice(3)]);
    expect(tester.replace(next).ok).toBe(true);
    expect(hitAt(tester, 200)).toBe(3n);
    expect(hitAt(tester, 12)).toBeUndefined();
    expect(hitAt(tester, 4)).toBe(1n);
    expect(hitAt(tester, 160)).toBe(40n);
  });

  it("refuses an invalid replaced region and keeps the last map", () => {
    const regions = Array.from({ length: 8 }, (_, at) => region(BigInt(at + 1)));
    const tester = new HitTester();
    expect(tester.replace(deepFrozen([...regions])).ok).toBe(true);

    const broken = deepFrozen({ ...regions[1], rect: { column: 0, row: 0, width: -1, height: 2 } });
    const next = deepFrozen([regions[0], broken, ...regions.slice(2)] as HitRegion[]);
    expect(tester.replace(next).ok).toBe(false);
    expect(hitAt(tester, 8)).toBe(2n);
  });
});
