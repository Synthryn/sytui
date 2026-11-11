import { View } from "../src/jsx/index.ts";
import { describe, expect, it } from "vitest";

import { nativeFacadeCommitAuthority } from "../src/native-facade-authority.ts";
import { abortNativeRootByEpoch } from "../src/native-facade-root-abort.ts";
import type { NativeRootCommit } from "../src/native-root.ts";

function commit(epoch: bigint, columns = 40, rows = 10): NativeRootCommit {
  return { epoch, phase: "prepared", root: View({}), viewport: { columns, rows } };
}

describe("nativeFacadeCommitAuthority", () => {
  const live = { columns: 211, rows: 49 };

  it("binds the live viewport, not the viewport of a prepared root", () => {
    const authority = nativeFacadeCommitAuthority({
      artifacts: undefined,
      committedRootCommit: null,
      preparedRootCommit: commit(7n),
      viewport: live,
    });
    expect(authority).toMatchObject({ rootEpoch: "7", columns: 211, rows: 49 });
  });
});

describe("abortNativeRootByEpoch", () => {
  it("aborts the prepared or pending root with the stale epoch and reports it", () => {
    const aborted: bigint[] = [];
    const roots = { preparedRootCommit: commit(2n), pendingRootCommit: commit(3n) };
    expect(abortNativeRootByEpoch(roots, "3", (c) => void aborted.push(c.epoch))).toBe(true);
    expect(aborted).toEqual([3n]);
  });

  it("reports false when the stale epoch is only a committed root", () => {
    const aborted: bigint[] = [];
    const roots = { preparedRootCommit: null, pendingRootCommit: commit(3n) };
    expect(abortNativeRootByEpoch(roots, "1", (c) => void aborted.push(c.epoch))).toBe(false);
    expect(aborted).toEqual([]);
  });
});
