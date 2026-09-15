import { describe, expect, it } from "vitest";
import type { InputInteractionReceipt, NativeFrameSnapshot } from "@sytui/host-node";

import {
  createComponentTestPerformanceObserver,
  MAX_COMPONENT_TEST_PERFORMANCE_SAMPLES,
} from "../src/index.ts";
import {
  recordComponentTestPerformanceCommit,
  recordComponentTestPerformanceInput,
} from "../src/component-renderer-performance.ts";
import {
  performanceCommitFromNative,
  performanceInputFromReceipt,
  recordPerformanceCommit,
} from "../src/component-renderer-performance-internal.ts";

const keyReceipt: InputInteractionReceipt = {
  command: null,
  event: { key: "Enter", modifiers: [], routeGeneration: "1", type: "key" },
  handled: true,
  keyboard: null,
  pointer: null,
  route: "keyboard",
  targetId: 1n,
  terminalFocused: true,
  viewport: null,
};

const pointerReceipt: InputInteractionReceipt = {
  ...keyReceipt,
  event: {
    action: "press",
    button: "primary",
    column: 2,
    delta: 0,
    modifiers: [],
    row: 1,
    routeGeneration: "1",
    type: "mouse",
  },
  route: "pointer",
};

function frame(text: string, hash: string): NativeFrameSnapshot {
  return {
    cells: [
      { headOffset: null, kind: "head", spanId: "1", styleId: "0" },
      { headOffset: null, kind: "empty", spanId: null, styleId: "0" },
    ],
    columns: 2,
    cursor: null,
    frameHash: hash,
    unicodeProfile: "sytui-unicode-17-narrow-v1",
    rows: 1,
    spans: [
      {
        column: 0,
        id: "1",
        row: 0,
        sourceEnd: null,
        sourceNode: null,
        sourceStart: null,
        styleId: "0",
        text,
        width: 1,
      },
    ],
  };
}

function commit(nativeFrame: NativeFrameSnapshot) {
  return {
    acknowledgement: { accepted: true, queued: 1, transaction: "1", woke: true },
    applied: {
      columns: nativeFrame.columns,
      nativeFrame,
      rootEpoch: "1",
      rows: nativeFrame.rows,
      sceneRevision: "1",
      sessionGeneration: "1",
      transaction: "1",
    },
    fullFrame: false,
    output: new Uint8Array([1, 2]),
    outputWriteCalls: 2,
  };
}

describe("component test performance observer", () => {
  it("correlates keyboard and pointer receipts with committed frames", () => {
    let now = 100;
    const observer = createComponentTestPerformanceObserver({ nowMicros: () => now });
    const firstFrame = frame("a", "a");
    const secondFrame = frame("b", "b");
    recordComponentTestPerformanceCommit(
      observer,
      performanceCommitFromNative(commit(firstFrame), null),
    );
    recordComponentTestPerformanceInput(observer, performanceInputFromReceipt(keyReceipt));
    now = 175;
    recordComponentTestPerformanceCommit(
      observer,
      performanceCommitFromNative(commit(secondFrame), firstFrame),
    );
    recordComponentTestPerformanceInput(observer, performanceInputFromReceipt(pointerReceipt));
    now = 200;
    recordComponentTestPerformanceCommit(
      observer,
      performanceCommitFromNative(commit(secondFrame), secondFrame),
    );

    expect(observer.snapshot()).toMatchObject({
      changedCells: 3,
      commits: 3,
      fullClears: 1,
      inputToFrame: [
        { frame: "b", handled: true, kind: "keyboard", latencyMicros: 75 },
        { frame: "b", handled: true, kind: "pointer", latencyMicros: 25 },
      ],
      queuePeak: 1,
      writeBytes: 6,
      writeCalls: 6,
    });
  });

  it("never exposes raw input or frame content through the public observer", () => {
    const samples: unknown[] = [];
    const observer = createComponentTestPerformanceObserver({
      nowMicros: () => 1,
      onSample: (sample) => samples.push(sample),
    });
    const secret = "do-not-export-input-or-render-text";
    const secretInput: InputInteractionReceipt = {
      ...keyReceipt,
      event: { routeGeneration: "1", text: secret, type: "paste" },
    };
    const secretFrame = frame(secret, "hash");
    recordComponentTestPerformanceInput(observer, performanceInputFromReceipt(secretInput));
    const projectedCommit = performanceCommitFromNative(commit(secretFrame), null);
    recordComponentTestPerformanceCommit(observer, projectedCommit);

    expect("recordInput" in observer).toBe(false);
    expect("recordCommit" in observer).toBe(false);
    expect(JSON.stringify(projectedCommit)).not.toContain(secret);
    expect(JSON.stringify(samples)).not.toContain(secret);
    expect(JSON.stringify(observer.snapshot())).not.toContain(secret);
  });

  it("skips frame projection when the observer is omitted", () => {
    const nativeCommit = commit(frame("secret", "hash"));
    expect(recordPerformanceCommit(undefined, nativeCommit, null)).toBeNull();

    const observer = createComponentTestPerformanceObserver({ nowMicros: () => 1 });
    recordPerformanceCommit(observer, nativeCommit, null);
    expect(observer.snapshot().commits).toBe(1);
  });

  it("bounds samples and stops after reset/dispose", () => {
    let now = 0;
    const observer = createComponentTestPerformanceObserver({
      maxSamples: 1,
      nowMicros: () => now,
    });
    const first = frame("a", "a");
    const second = frame("b", "b");
    recordComponentTestPerformanceInput(observer, performanceInputFromReceipt(keyReceipt));
    now = 1;
    recordComponentTestPerformanceCommit(
      observer,
      performanceCommitFromNative(commit(first), null),
    );
    recordComponentTestPerformanceInput(observer, performanceInputFromReceipt(pointerReceipt));
    now = 2;
    recordComponentTestPerformanceCommit(
      observer,
      performanceCommitFromNative(commit(second), first),
    );
    expect(observer.snapshot().inputToFrame).toHaveLength(1);

    observer.reset();
    expect(observer.snapshot()).toMatchObject({
      changedCells: 0,
      commits: 0,
      fullClears: 0,
      inputToFrame: [],
      resetCount: 1,
      writeBytes: 0,
      writeCalls: 0,
    });
    observer.dispose();
    recordComponentTestPerformanceInput(observer, performanceInputFromReceipt(keyReceipt));
    recordComponentTestPerformanceCommit(
      observer,
      performanceCommitFromNative(commit(frame("c", "c")), null),
    );
    expect(observer.snapshot().disposed).toBe(true);
    expect(observer.snapshot().commits).toBe(0);
  });

  it("rejects an unbounded sample limit", () => {
    expect(() =>
      createComponentTestPerformanceObserver({
        maxSamples: MAX_COMPONENT_TEST_PERFORMANCE_SAMPLES + 1,
      }),
    ).toThrow("maxSamples");
  });
});
