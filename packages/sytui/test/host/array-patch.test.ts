import { describe, expect, it } from "vitest";
import { patchedPositions, recordArrayPatch } from "../../src/runtime/array-patch.ts";

const records = (count: number): object[] => Array.from({ length: count }, (_, id) => ({ id }));

function replaced(base: object[], positions: number[]): object[] {
  const next = [...base];
  for (const position of positions) next[position] = { replaced: position };
  return next;
}

describe("patchedPositions", () => {
  it("finds replaced records by comparing the arrays", () => {
    const base = records(500);
    expect(patchedPositions(replaced(base, [499, 3]), base)).toEqual([3, 499]);
    expect(patchedPositions(base, base)).toEqual([]);
  });

  it("gives up on arrays of another length or with many replacements", () => {
    const base = records(4000);
    expect(patchedPositions(base.slice(1), base)).toBeUndefined();
    expect(
      patchedPositions(replaced(base, base.map((_, at) => at).slice(0, 2000)), base),
    ).toBeUndefined();
  });

  it("follows recorded patches through skipped steps without comparing", () => {
    const base = records(8);
    const middle = replaced(base, [2]);
    const last = replaced(middle, [5]);
    // The records are not what the patch says, so only the recorded chain can explain `last`.
    recordArrayPatch(middle, base, [2]);
    recordArrayPatch(last, middle, [5, 2]);
    expect(patchedPositions(last, base)).toEqual([2, 5]);
  });
});
