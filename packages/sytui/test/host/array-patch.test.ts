import { describe, expect, it } from "vitest";
import { patchShifts, recordArrayPatch } from "../../src/runtime/array-patch.ts";

describe("moved runs", () => {
  it("are named for the array a patch was made from, not through a chain", () => {
    const run = { start: 2, count: 5, columns: 0, rows: 3 };
    const [base, middle, last] = [[{}], [{}], [{}]];
    recordArrayPatch(middle, base, [4]);
    recordArrayPatch(last, middle, [], [run]);

    // The runs of a longer chain are not one offset from the base.
    expect(patchShifts(last, base)).toBeUndefined();
    expect(patchShifts(last, middle)).toEqual([run]);
  });
});
