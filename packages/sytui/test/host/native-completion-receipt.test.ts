import { describe, expect, it } from "vitest";

import { createElement } from "react";
import { createHarness } from "../react/direct-helpers.ts";
import { loadedNativeSession } from "../../src/host/native-binding.ts";
import { createNativeSession, type NativeCommitContext } from "../../src/host/index.ts";
import type { NativeSessionHandle } from "../../src/host/native-public-types.ts";
import { eventually } from "../support/eventually.ts";

const viewport = Object.freeze({ columns: 40, rows: 8 });

function fakeSession(completionReceipt?: (transaction: string) => unknown): NativeSessionHandle {
  class NativeSession {
    readonly enableCompletionReceipts =
      completionReceipt === undefined ? undefined : () => undefined;
    readonly completionReceipt = completionReceipt;
    readonly commit = () => ({ accepted: true, queued: 0, transaction: "1", woke: false });
    readonly dispose = () => undefined;
    readonly drainEvents = () => [];
    readonly drainInputEvents = () => new Uint8Array();
    readonly drainOutput = () => new Uint8Array();
    readonly feedInput = () => 0;
    readonly isDisposed = () => false;
    readonly lastFrameRevision = () => "3";
    readonly pendingEvents = () => 0;
    readonly pendingInputEvents = () => 0;
    readonly pendingOutput = () => 0;
    readonly resize = () => ({ columns: 1, rows: 1, sequence: "1", woke: false });
    readonly setWakeHandler = () => undefined;
    readonly wakeCount = () => 0;
  }
  return new (loadedNativeSession(NativeSession, "native-completion-receipt-test", undefined))();
}

const wireReceipt = {
  applyMicros: "10",
  styleMicros: "20",
  layoutMicros: "30",
  compositionMicros: "4",
  damageMicros: "5",
  outputMicros: "6",
  receiptMicros: "7",
  schedulingMicros: "8",
  totalMicros: "90",
  outputBytes: "1234",
  caches: {
    lines: { hits: "1", misses: "2", evictions: "3" },
    glyphs: { hits: "4", misses: "5", evictions: "6" },
    rasters: { hits: "7", misses: "8", evictions: "9" },
  },
};

describe("native completion receipt adapter", () => {
  it("converts decimal-string phases into frozen numbers", () => {
    const receipt = fakeSession(() => wireReceipt).completionReceipt?.("1");
    expect(receipt).toEqual({
      applyMicros: 10,
      styleMicros: 20,
      layoutMicros: 30,
      compositionMicros: 4,
      damageMicros: 5,
      outputMicros: 6,
      receiptMicros: 7,
      schedulingMicros: 8,
      totalMicros: 90,
      outputBytes: 1234,
      caches: {
        lines: { hits: 1, misses: 2, evictions: 3 },
        glyphs: { hits: 4, misses: 5, evictions: 6 },
        rasters: { hits: 7, misses: 8, evictions: 9 },
      },
    });
    expect(Object.isFrozen(receipt)).toBe(true);
  });

  it("reports a missing receipt as null and an artifact without the method as absent", () => {
    expect(fakeSession(() => null).completionReceipt?.("1")).toBeNull();
    expect(fakeSession().completionReceipt).toBeUndefined();
    expect(fakeSession().enableCompletionReceipts).toBeUndefined();
  });

  it.each([
    ["a total that is not the phase sum", { ...wireReceipt, totalMicros: "91" }],
    ["a number instead of a decimal string", { ...wireReceipt, styleMicros: 20 }],
    ["a negative duration", { ...wireReceipt, schedulingMicros: "-5" }],
    ["a counter that is not a count", { ...wireReceipt, caches: { lines: { hits: "x" } } }],
    ["a missing phase", { ...wireReceipt, damageMicros: undefined }],
    ["a non-object", "69"],
  ])("rejects %s instead of publishing it", (_name, value) => {
    expect(() => fakeSession(() => value).completionReceipt?.("1")).toThrow(/completion receipt/u);
  });
});

function commitRoot(): Readonly<{ encoded: Uint8Array; context: NativeCommitContext }> {
  const h = createHarness();
  h.root.render(createElement("view", null, createElement("view", { id: "go" })));
  const committed = h.take();
  if (committed === null) throw new Error("the render produced no commit");
  return {
    encoded: committed.encoded,
    context: { sessionGeneration: "1", sceneRevision: "1", rootEpoch: "1", ...viewport },
  };
}

function required<Value>(value: Value | undefined, name: string): Value {
  if (value === undefined) throw new Error(`${name} is unavailable on the native artifact`);
  return value;
}

describe("native completion receipt on the loaded artifact", () => {
  it("is opt-in, keeps the commit event, and reports Rust phases for an armed commit", async () => {
    const session = createNativeSession({ headless: true });
    try {
      const enable = required(session.enableCompletionReceipts, "enableCompletionReceipts");
      const read = required(session.completionReceipt, "completionReceipt");
      const commitWithContext = required(session.commitWithContext, "commitWithContext");
      const waitForCommit = required(session.waitForCommit, "waitForCommit");
      expect(() => read.call(session, "1")).toThrow(/not enabled/u);

      enable.call(session);
      const root = commitRoot();
      const commit = commitWithContext.call(session, root.encoded, root.context);
      expect(commit.accepted).toBe(true);
      // Native gives up on one wait after five seconds; only the test limit ends this one.
      await eventually(() => expect(waitForCommit.call(session, commit.transaction)).toBe(true));
      expect(session.drainEvents(1).map((event) => event.transaction)).toEqual([
        commit.transaction,
      ]);

      const receipt = read.call(session, commit.transaction);
      expect(receipt).not.toBeNull();
      expect(read.call(session, commit.transaction)).toEqual(receipt);
      expect(read.call(session, "999")).toBeNull();
    } finally {
      session.close();
    }
  });
});
