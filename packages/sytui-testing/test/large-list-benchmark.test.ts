import { describe, expect, it } from "vitest";

import {
  LARGE_LIST_CONTROL_INTERFACE_REVISION,
  LARGE_LIST_FIXTURE,
  LARGE_LIST_POINTER_JUMP,
  largeListControlOperations,
  validateLargeListControlFrames,
  validateLargeListFixture,
} from "../../../benchmarks/large-list-fixture.ts";
import { runLargeListHostBenchmark } from "../../../benchmarks/large-list-host.ts";

describe("SyTUI host-backed large-list fixture", () => {
  it("keeps the comparison input stable and complete", () => {
    validateLargeListFixture(LARGE_LIST_FIXTURE);
    const operations = largeListControlOperations();

    expect(LARGE_LIST_CONTROL_INTERFACE_REVISION).toBe("0.3");
    expect(operations).toHaveLength(40 + 180 + 1 + 6);
    expect(operations.slice(0, 40)).toHaveLength(40);
    expect(operations.filter((operation) => operation.kind === "move")).toHaveLength(180);
    expect(operations.at(-7)).toEqual({ index: LARGE_LIST_POINTER_JUMP, kind: "pointer-jump" });
    expect(operations.filter((operation) => operation.kind === "resize")).toHaveLength(6);
    expect(LARGE_LIST_FIXTURE.resizeStorm.map((viewport) => viewport.columns)).toContain(20);
  });

  it("exercises the full fixture at the native host boundary with semantic parity", async () => {
    let clock = 0;
    const report = await runLargeListHostBenchmark({
      nowMicros: () => {
        clock += 100;
        return clock;
      },
      sampleResources: false,
      samples: 1,
      warmup: 0,
    });

    expect(report.boundary).toMatchObject({
      comparison: "verified",
      renderer: "native-component-test-host",
    });
    expect(report.benchmarkRevision).toBe("0.2");
    expect(report.hostBoundaryRevision).toBe("0.2");
    expect(report.fixture.logicalRows).toBeGreaterThanOrEqual(10_000);
    expect(report.operations).toBe(227);
    expect(report.semanticParity).toBe("verified");
    expect(report.control).toMatchObject({
      adapterName: "sytui-native-large-list-control",
      operations: 227,
      samples: 1,
      warmup: 0,
    });
    expect(report.controlRepresentativeFrames.wide.viewport).toEqual({ columns: 80, rows: 24 });
    expect(report.controlRepresentativeFrames.narrow.viewport).toEqual({ columns: 20, rows: 8 });
    expect(report.control.phases.moves.operationCount).toBe(180);
    expect(report.control.phases.moves.p95Micros).toBeGreaterThanOrEqual(
      report.control.phases.moves.p50Micros,
    );
    expect(report.control.bounds.logicalRows).toBe(10_000);
    expect(report.control.bounds.maxMaterializedRows).toBeLessThanOrEqual(28);
    expect(report.control.bounds.maxKeyReadsPerOperation).toBeLessThanOrEqual(28);
    expect(report.control.memory).toMatchObject({
      available: false,
      peakBytes: null,
      source: "process-rss-includes-js-and-native",
    });
    expect(report.memory).toMatchObject({
      available: false,
      peakBytes: null,
      source: "process-rss-includes-js-and-native",
    });
    expect(report.phases.streaming.operationCount).toBe(40);
    expect(report.phases.moves.operationCount).toBe(180);
    expect(report.phases["pointer-jump"].operationCount).toBe(1);
    expect(report.phases["resize-storm"].operationCount).toBe(6);
    expect(report.phases.moves.p50Micros).toBeGreaterThan(0);
    expect(report.phases.moves.p95Micros).toBeGreaterThanOrEqual(report.phases.moves.p50Micros);
    expect(report.bounds.logicalRows).toBe(10_000);
    expect(report.bounds.maxMaterializedRows).toBeLessThanOrEqual(28);
    expect(report.bounds.maxRenderedRows).toBeLessThanOrEqual(28);
    expect(report.bounds.maxKeyReadsPerOperation).toBeLessThanOrEqual(28);
    expect(report.bounds.maxItemReadsPerOperation).toBeLessThanOrEqual(28);
    expect(report.frames.map((frame) => frame.viewport.columns)).toContain(20);
    expect(report.frames.every((frame) => frame.nativeFrameHash.length > 0)).toBe(true);
    expect(report.frames.every((frame) => frame.rows.length === frame.materializedRows)).toBe(true);
    validateLargeListControlFrames(report.frames);
    const pointerFrame = report.frames.at(3);
    expect(pointerFrame).toBeDefined();
    expect(pointerFrame?.activeIndex).toBe(LARGE_LIST_POINTER_JUMP);
    expect(pointerFrame?.phase).toBe("pointer-jump");
    expect(pointerFrame?.visibleStart).toBeLessThanOrEqual(LARGE_LIST_POINTER_JUMP);
    expect(pointerFrame?.visibleEnd).toBeGreaterThan(LARGE_LIST_POINTER_JUMP);
    const streamFrame = report.frames.find((frame) => frame.phase === "streaming");
    expect(streamFrame?.streamRevision).toBe(40);
    expect(streamFrame?.rows[0]).toEqual({ index: 0, key: "row-0", text: "row 0 update 40" });
    expect(streamFrame?.semanticHash).not.toBe(report.frames[0]?.semanticHash);
    expect(report.frames.every((frame) => frame.semanticHash.length === 64)).toBe(true);
    expect(report.frames.every((frame) => frame.frameHash.length === 64)).toBe(true);
  }, 120_000);

  it("covers every phase operation in each measured sample", async () => {
    let clock = 0;
    const report = await runLargeListHostBenchmark({
      nowMicros: () => {
        clock += 100;
        return clock;
      },
      sampleResources: false,
      samples: 2,
      warmup: 0,
    });

    expect(report.samples).toBe(2);
    expect(report.phases.streaming.operationCount).toBe(80);
    expect(report.phases.moves.operationCount).toBe(360);
    expect(report.phases["pointer-jump"].operationCount).toBe(2);
    expect(report.phases["resize-storm"].operationCount).toBe(12);
    expect(report.control.phases.streaming.operationCount).toBe(80);
    expect(report.control.phases.moves.operationCount).toBe(360);
    expect(report.control.phases["pointer-jump"].operationCount).toBe(2);
    expect(report.control.phases["resize-storm"].operationCount).toBe(12);
  }, 120_000);

  it.skipIf(process.env.SYTUI_LARGE_LIST_PERF !== "1")(
    "enforces opt-in host phase budgets",
    async () => {
      const report = await runLargeListHostBenchmark({ samples: 3, warmup: 1 });

      expect(report.memory.available).toBe(true);
      expect(report.phases.moves.p95Micros).toBeLessThan(5_000_000);
      expect(report.phases["pointer-jump"].p95Micros).toBeLessThan(5_000_000);
      expect(report.phases["resize-storm"].p95Micros).toBeLessThan(5_000_000);
    },
    300_000,
  );
});
