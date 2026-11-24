import { describe, expect, it } from "vitest";
import {
  patchShifts,
  patchedPositions,
  recordArrayPatch,
  rewrittenPositions,
} from "../../src/runtime/array-patch.ts";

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

describe("moved runs", () => {
  const run = { start: 2, count: 5, columns: 0, rows: 3 };

  it("counts moved positions as differing but not as rewritten", () => {
    const base = records(10);
    const next = replaced(base, [0, 8]);
    recordArrayPatch(next, base, [0, 8], [run]);
    expect(patchedPositions(next, base)).toEqual([0, 2, 3, 4, 5, 6, 8]);
    expect(rewrittenPositions(next, base)).toEqual([0, 8]);
    expect(patchShifts(next, base)).toEqual([run]);
  });

  it("keeps a position rewritten that any step of the chain rewrote", () => {
    const base = records(10);
    const middle = replaced(base, [4]);
    const last = replaced(middle, [3]);
    recordArrayPatch(middle, base, [4]);
    recordArrayPatch(last, middle, [], [run]);
    expect(rewrittenPositions(last, base)).toEqual([4]);
    // The runs of a longer chain are not one offset from the base, so they are not named.
    expect(patchShifts(last, base)).toBeUndefined();
    expect(patchShifts(last, middle)).toEqual([run]);
  });

  it("counts every differing position of arrays that no patch connects", () => {
    const base = records(10);
    expect(rewrittenPositions(replaced(base, [1, 6]), base)).toEqual([1, 6]);
  });
});
