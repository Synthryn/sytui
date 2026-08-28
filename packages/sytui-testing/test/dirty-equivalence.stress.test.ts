import { describe, expect, it } from "vitest";

import {
  DIRTY_EQUIVALENCE_CORPUS,
  DIRTY_TRANSITION_COUNT,
  runDirtyEquivalence,
} from "../src/index.ts";

describe("SyTUI dirty equivalence stress coverage", () => {
  it("matches the clean renderer across one million generated transitions", () => {
    const first = runDirtyEquivalence();
    const second = runDirtyEquivalence();

    expect(first.status).toBe("passed");
    expect(first.corpus.transitions).toBe(DIRTY_EQUIVALENCE_CORPUS.length);
    expect(first.generated.transitions).toBe(DIRTY_TRANSITION_COUNT);
    expect(first.generated.mismatches).toBe(0);
    expect(first.generated.cleanHash).toBe(first.generated.dirtyHash);
    expect(first.generated.cleanHash).toBe(second.generated.cleanHash);
    expect(first.implementationBound).toBe(false);
    expect(first.implementationStatus).toBe("unavailable");
    expect(first.unavailablePaths).toEqual(["layout", "cache", "composition", "scroll", "patch"]);
  }, 120_000);
});
