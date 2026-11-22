import { describe, expect, it } from "vitest";

import {
  MAX_NATIVE_RECOVERY_GRAPH_BYTES,
  cloneNativeCommitContext,
  cloneNativeSnapshotWithSize,
} from "../../src/host/native-recovery-snapshot.ts";
import type { NativeCommitContext } from "../../src/host/native-context.ts";

/** A commit context shaped like a mounted document: one binding and one style state per node. */
function documentContext(nodes: number): NativeCommitContext {
  const ids = Array.from({ length: nodes }, (_, index) => String(index + 1));
  return {
    sessionGeneration: "1",
    sceneRevision: "1",
    rootEpoch: "1",
    columns: 150,
    rows: 45,
    targetBindings: ids.map((id) => ({ publicNode: id, nativeNode: id, generation: "1" })),
    styleStates: ids.map((id) => ({
      node: id,
      generation: "1",
      focus: false,
      focusVisible: false,
      focusWithin: false,
    })),
  };
}

describe("native recovery snapshot graph bound", () => {
  it("holds the commit context of a 5,000-line document (40,000 nodes)", () => {
    const context = documentContext(40_004);

    const cloned = cloneNativeCommitContext(context);

    expect(cloned.targetBindings).toHaveLength(40_004);
    expect(cloned.styleStates).toHaveLength(40_004);
    expect(cloneNativeSnapshotWithSize(context).graphBytes).toBeLessThanOrEqual(
      MAX_NATIVE_RECOVERY_GRAPH_BYTES,
    );
  });
});
