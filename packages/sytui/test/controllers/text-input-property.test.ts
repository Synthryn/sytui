import { describe, expect, it } from "vitest";
import { fullBoundaries, runMixedEdits } from "./text-input-property-case.ts";

describe("incremental boundaries", () => {
  it("matches full segmentation across mixed edits", () => {
    const result = runMixedEdits(1_024);
    expect(result.cursors).toEqual(fullBoundaries(result.value));
  });
});
