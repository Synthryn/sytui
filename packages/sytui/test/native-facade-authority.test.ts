import { View } from "../src/jsx/index.ts";
import { describe, expect, it } from "vitest";

import {
  isNativeCommitOvertaken,
  nativeFacadeCommitAuthority,
} from "../src/native-facade-authority.ts";
import {
  abortNativeRootByEpoch,
  restoreRefusedDirectFrame,
} from "../src/native-facade-root-abort.ts";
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

describe("restoreRefusedDirectFrame", () => {
  const mutations = Uint8Array.of(1, 2, 3, 4);
  const root = (submitted: boolean): NativeRootCommit => ({
    ...commit(4n),
    direct: { encoded: mutations, changed: true, submitted },
  });

  it("makes a frame unsent again when the refused submission was the one carrying it", () => {
    // Aborting the root then hands its mutations to the next frame: later batches are deltas on them.
    const prepared = root(true);
    restoreRefusedDirectFrame(
      { preparedRootCommit: prepared, pendingRootCommit: null },
      "4",
      Uint8Array.from(mutations),
    );
    expect(prepared.direct?.submitted).toBe(false);
  });

  it("leaves a frame alone when the refused submission was a later one without its mutations", () => {
    // The engine already holds the mutations; sending them again would create every node twice.
    const prepared = root(true);
    restoreRefusedDirectFrame(
      { preparedRootCommit: prepared, pendingRootCommit: null },
      "4",
      Uint8Array.of(9),
    );
    expect(prepared.direct?.submitted).toBe(true);
  });

  it("leaves the frame of another root alone", () => {
    const prepared = root(true);
    restoreRefusedDirectFrame(
      { preparedRootCommit: prepared, pendingRootCommit: null },
      "3",
      Uint8Array.from(mutations),
    );
    expect(prepared.direct?.submitted).toBe(true);
  });
});

const context = (rootEpoch: string, extra: object = {}) => ({
  sessionGeneration: "1",
  sceneRevision: rootEpoch,
  rootEpoch,
  columns: 80,
  rows: 24,
  ...extra,
});

describe("isNativeCommitOvertaken", () => {
  it("is a follow-up for a root older than the one the engine was last given", () => {
    expect(isNativeCommitOvertaken(context("5"), context("6"))).toBe(true);
  });

  it("is not the same root, a newer root, or the first submission", () => {
    expect(isNativeCommitOvertaken(context("6"), context("6"))).toBe(false);
    expect(isNativeCommitOvertaken(context("7"), context("6"))).toBe(false);
    expect(isNativeCommitOvertaken(context("5"), undefined)).toBe(false);
  });

  it("never holds back recovery, which resubmits an earlier root on purpose", () => {
    expect(isNativeCommitOvertaken(context("5", { fullFrame: true }), context("6"))).toBe(false);
    expect(
      isNativeCommitOvertaken(context("5", { recoveryOfTransaction: "9" }), context("6")),
    ).toBe(false);
  });

  it("lets the previous root back in once the admitted root was aborted", () => {
    expect(isNativeCommitOvertaken(context("5"), context("6"), new Set(["6"]))).toBe(false);
    expect(isNativeCommitOvertaken(context("5"), context("6"), new Set(["4"]))).toBe(true);
  });

  it("does not compare roots of different sessions", () => {
    expect(isNativeCommitOvertaken(context("5"), { ...context("6"), sessionGeneration: "2" })).toBe(
      false,
    );
  });
});
