import { describe, expect, it } from "vitest";

import {
  DIRTY_EQUIVALENCE_CORPUS,
  renderCleanFrame,
  runDirtyEquivalence,
} from "./support/dirty-equivalence.ts";

const DIRTY_SMOKE_TRANSITION_COUNT = 10_000;

describe("dirty equivalence", () => {
  it("matches the clean renderer for the fixed corpus and a generated sequence", () => {
    const first = runDirtyEquivalence({ transitions: DIRTY_SMOKE_TRANSITION_COUNT });
    const second = runDirtyEquivalence({ transitions: DIRTY_SMOKE_TRANSITION_COUNT });

    expect(first.status).toBe("passed");
    expect(first.corpus.transitions).toBe(DIRTY_EQUIVALENCE_CORPUS.length);
    expect(first.generated.transitions).toBe(DIRTY_SMOKE_TRANSITION_COUNT);
    expect(first.generated.mismatches).toBe(0);
    expect(first.generated.cleanHash).toBe(first.generated.dirtyHash);
    expect(first.generated.cleanHash).toBe(second.generated.cleanHash);
  }, 120_000);

  it("reports the first clean-versus-dirty mismatch", () => {
    const report = runDirtyEquivalence({
      dirtyRender: (state, previous, transition) => {
        const frame = [...renderCleanFrame(state, previous, transition)];
        frame[0] = 1;
        return frame;
      },
      transitions: 4,
    });

    expect(report.status).toBe("failed");
    expect(report.generated.mismatches).toBe(4);
    expect(report.generated.firstMismatch?.cell).toBe(0);
  });
});
