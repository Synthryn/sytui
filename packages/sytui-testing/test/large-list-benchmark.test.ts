import { describe, expect, it } from "vitest";

import {
  LARGE_LIST_FIXTURE,
  LARGE_LIST_POINTER_JUMP,
  largeListControlOperations,
  validateLargeListFixture,
} from "../../../benchmarks/large-list-fixture.ts";
import { runLargeListHostBenchmark } from "../../../benchmarks/large-list-host.ts";

describe("SyTUI host-backed large-list fixture", () => {
  it("keeps the comparison input stable and complete", () => {
    validateLargeListFixture(LARGE_LIST_FIXTURE);
    const operations = largeListControlOperations();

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
      comparison: "not-run",
      renderer: "native-component-test-host",
    });
    expect(report.fixture.logicalRows).toBeGreaterThanOrEqual(10_000);
    expect(report.operations).toBe(227);
    expect(report.semanticParity).toBe("verified");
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
    const pointerFrame = report.frames.at(3);
    expect(pointerFrame).toBeDefined();
    expect(pointerFrame?.activeIndex).toBe(LARGE_LIST_POINTER_JUMP);
    expect(pointerFrame?.phase).toBe("pointer-jump");
    expect(pointerFrame?.visibleStart).toBeLessThanOrEqual(LARGE_LIST_POINTER_JUMP);
    expect(pointerFrame?.visibleEnd).toBeGreaterThan(LARGE_LIST_POINTER_JUMP);
    expect(report.frames.every((frame) => frame.semanticHash.length === 64)).toBe(true);
    expect(report.frames.every((frame) => frame.frameHash.length === 64)).toBe(true);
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
