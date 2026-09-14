import { describe, expect, it } from "vitest";
import type { InputInteractionReceipt, NativeFrameSnapshot } from "@sytui/host-node";

import {
  createComponentTestPerformanceObserver,
  MAX_COMPONENT_TEST_PERFORMANCE_SAMPLES,
} from "../src/index.ts";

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

describe("component test performance observer", () => {
  it("correlates keyboard and pointer receipts with committed frames", () => {
    let now = 100;
    const observer = createComponentTestPerformanceObserver({ nowMicros: () => now });
    observer.recordCommit({
      frame: "f0",
      fullFrame: false,
      nativeFrame: frame("a", "a"),
      queue: 1,
      writeBytes: 10,
      writeCalls: 2,
    });
    observer.recordInput(keyReceipt);
    now = 175;
    observer.recordCommit({
      frame: "f1",
      fullFrame: false,
      nativeFrame: frame("b", "b"),
      queue: 3,
      writeBytes: 4,
      writeCalls: 1,
    });
    observer.recordInput(pointerReceipt);
    now = 200;
    observer.recordCommit({
      frame: "f2",
      fullFrame: false,
      nativeFrame: frame("b", "b"),
      queue: 2,
      writeBytes: 0,
      writeCalls: 0,
    });

    expect(observer.snapshot()).toMatchObject({
      changedCells: 3,
      commits: 3,
      fullClears: 1,
      inputToFrame: [
        { frame: "f1", handled: true, kind: "keyboard", latencyMicros: 75 },
        { frame: "f2", handled: true, kind: "pointer", latencyMicros: 25 },
      ],
      queuePeak: 3,
      writeBytes: 14,
      writeCalls: 3,
    });
  });

  it("bounds samples and stops after reset/dispose", () => {
    let now = 0;
    const observer = createComponentTestPerformanceObserver({
      maxSamples: 1,
      nowMicros: () => now,
    });
    observer.recordInput(keyReceipt);
    now = 1;
    observer.recordCommit({
      frame: "f1",
      fullFrame: true,
      nativeFrame: frame("a", "a"),
      queue: 0,
      writeBytes: 1,
      writeCalls: 1,
    });
    observer.recordInput(pointerReceipt);
    now = 2;
    observer.recordCommit({
      frame: "f2",
      fullFrame: false,
      nativeFrame: frame("b", "b"),
      queue: 0,
      writeBytes: 1,
      writeCalls: 1,
    });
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
    observer.recordInput(keyReceipt);
    observer.recordCommit({
      frame: "ignored",
      fullFrame: true,
      nativeFrame: frame("c", "c"),
      queue: MAX_COMPONENT_TEST_PERFORMANCE_SAMPLES,
      writeBytes: 1,
      writeCalls: 1,
    });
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
