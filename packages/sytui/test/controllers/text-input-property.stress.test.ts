import { describe, expect, it } from "vitest";
import { fullBoundaries, runMixedEdits } from "./text-input-property-case.ts";

describe("incremental boundaries at scale", () => {
  it("matches full segmentation across mixed edits", () => {
    const result = runMixedEdits(20_000);
    expect(result.cursors).toEqual(fullBoundaries(result.value));
  });
});
