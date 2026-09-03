import { describe, expect, it } from "vitest";

import {
  loadNativeBinding,
  type NativeAppliedCommit,
  type NativeGeometryHitRegion,
  type NativeGeometryPlacement,
  type NativeInteractionGeometry,
} from "@sytui/host-node";

import {
  bindNativeBenchmarkModalScope,
  waitForNativeReadyCount,
} from "../src/benchmarks-native-interaction.ts";
import { runNativeW02, runNativeW07 } from "../src/benchmarks-native-workloads.ts";
import { runTierABenchmarks, type BenchmarkAdapterResult } from "../src/index.ts";
import { adapterProbe } from "./fixtures/benchmark-adapter.ts";

const nativeModalTarget = Object.freeze({ generation: "1", nativeNode: "4", node: "4" });
const nativeModalPlacement: NativeGeometryPlacement = Object.freeze({
  clippedRect: { column: 0, height: 1, row: 0, width: 4 },
  contentRect: { column: 0, height: 1, row: 0, width: 4 },
  generation: "1",
  isOverlay: false,
  modalScope: nativeModalTarget,
  nativeNode: "4",
  nativeOwner: "3",
  node: "4",
  owner: "3",
  rect: { column: 0, height: 1, row: 0, width: 4 },
  scrollExtent: { height: 1, width: 4 },
  scrollOffset: { columns: 0, rows: 0 },
  sourceOrder: 0,
  visible: true,
  zIndex: 0,
});
const nativeModalHitRegion: NativeGeometryHitRegion = Object.freeze({
  clipRect: { column: 0, height: 1, row: 0, width: 4 },
  owner: nativeModalTarget,
  ownerSpan: { column: 0, height: 1, row: 0, width: 4 },
  paintOrder: 0,
  modalScope: nativeModalTarget,
  rect: { column: 0, height: 1, row: 0, width: 4 },
  scrollOffset: { columns: 0, rows: 0 },
  target: nativeModalTarget,
  visible: true,
});
const nativeModalWitness = Object.freeze({
  columns: 80,
  rootEpoch: "1",
  rows: 24,
  sceneRevision: "1",
  sessionGeneration: "1",
  transaction: "1",
});
const nativeModalGeometry: NativeInteractionGeometry = Object.freeze({
  geometryHash: "1",
  hitRegions: Object.freeze([nativeModalHitRegion]),
  placements: Object.freeze([nativeModalPlacement]),
  witness: nativeModalWitness,
});

function nativeModalApplied(geometry: NativeInteractionGeometry): NativeAppliedCommit {
  return {
    columns: 80,
    geometry,
    rootEpoch: "1",
    rows: 24,
    sceneRevision: "1",
    sessionGeneration: "1",
    transaction: "1",
  };
}

describe("SyTUI Tier A headless benchmarks", () => {
  it("emits representative Tier A workloads with schema-valid records", () => {
    const report = runTierABenchmarks({
      adapterProbe,
      workloads: ["W00", "W04", "W09"],
      samples: 1,
      warmup: 0,
    });

    expect(report.measurements.map((measurement) => measurement.workloadId)).toEqual([
      "W00",
      "W04",
      "W09",
    ]);
    expect(report.dedicatedHost).toBe(false);
    expect(report.wallTimeBudgetsEnforced).toBe(false);
    expect(report.measurements).toHaveLength(3);
    for (const measurement of report.measurements) {
      expect(measurement.result.status).toBe("available");
      expect(measurement.result.correctnessHash).toMatch(/^[a-f0-9]{64}$/u);
      expect(measurement.counters.nodesVisited).toBeGreaterThan(0);
      expect(Object.values(measurement.phases).every((value) => value >= 0)).toBe(true);
    }
  }, 120_000);

  it("repeats the same correctness hashes for a fixed adapter probe", () => {
    const options = { workloads: ["W00"] as const, samples: 1, warmup: 0 };
    const first = runTierABenchmarks(options);
    const second = runTierABenchmarks(options);

    expect(first.correctnessHash).toBe(second.correctnessHash);
    expect(first.measurements.map((measurement) => measurement.result.correctnessHash)).toEqual(
      second.measurements.map((measurement) => measurement.result.correctnessHash),
    );
  });

  it("preserves queue peaks when aggregating multiple samples", () => {
    const report = runTierABenchmarks({
      workloads: ["W00"],
      sampleResources: false,
      samples: 3,
      warmup: 0,
    });
    const measurement = report.measurements.at(0);
    expect(measurement?.counters.queuePeak).toBe(1);
    expect(measurement?.result.queuePeak).toBe(1);
  });

  it("binds report identity to the verified native artifact", () => {
    const identity = loadNativeBinding().artifactIdentity;
    expect(identity).toBeDefined();
    const report = runTierABenchmarks({ workloads: ["W00"], samples: 1, warmup: 0 });

    expect(report.artifactHash).toBe(identity?.sha256);
    expect(report.environment.compiler).toBe(identity?.compiler);
    expect(report.environment.routeHash).toBe(identity?.routeHash);
  });

  it("rejects benchmark identity overrides that do not match the native artifact", () => {
    expect(() =>
      runTierABenchmarks({
        environment: { artifactHash: "0".repeat(64) },
        workloads: ["W00"],
        samples: 1,
        warmup: 0,
      }),
    ).toThrow("benchmark artifactHash must match the verified native artifact");
  });

  it("rejects a Tier A run without the W09 adapter proof", () => {
    expect(() => runTierABenchmarks({ workloads: ["W09"], samples: 1, warmup: 0 })).toThrow(
      "native JSX adapter probe",
    );
  });

  it("waits for every native record admitted by one input feed", () => {
    let readinessChecks = 0;
    waitForNativeReadyCount(
      () => {
        readinessChecks += 1;
        return readinessChecks;
      },
      "input admission",
      3,
    );
    expect(readinessChecks).toBe(3);
  });

  it("reports the maximum queue peak across samples without averaging it", () => {
    let calls = 0;
    const adapterWithChangingQueue = (nodeCount: number): BenchmarkAdapterResult => {
      const queuePeak = 7 - Math.min(4, Math.floor(calls / 3) * 4);
      calls += 1;
      return {
        correctness: { nodeCount },
        counters: {
          allocations: 1,
          bytes: 1,
          cellsScanned: 1,
          changedCells: 1,
          nodesVisited: 1,
          queuePeak,
          writeCalls: 1,
        },
      };
    };
    const measurement = runTierABenchmarks({
      adapterProbe: adapterWithChangingQueue,
      workloads: ["W09"],
      samples: 2,
      warmup: 0,
    }).measurements[0];

    expect(measurement?.result.queuePeak).toBe(7);
    expect(measurement?.counters.queuePeak).toBe(7);
  });

  it("keeps W02 mutation checkpoints at 50, 500, and the capped 5000 target", () => {
    const execution = runNativeW02(() => 0);
    expect(execution.correctness).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ mutationPercent: 0, requestedMutations: 0 }),
        expect.objectContaining({ mutationPercent: 1, requestedMutations: 50 }),
        expect.objectContaining({ mutationPercent: 10, requestedMutations: 500 }),
        expect.objectContaining({ mutationPercent: 100, requestedMutations: 4_999 }),
      ]),
    );
  }, 120_000);

  it("binds W07 wide spans and underlay evidence to the native overlay destination", () => {
    const execution = runNativeW07(() => 0);
    expect(execution.correctness).toMatchObject({
      frameEvidence: {
        popover: {
          sourceSpan: { column: 30, row: 2, text: "界", width: 2 },
          span: { column: 26, row: 4, text: "界", width: 2 },
          underlay: { column: 0, row: 3 },
          underlaySpan: { column: 0, row: 3, text: "c", width: 1 },
        },
      },
    });
  }, 120_000);

  it("binds W07 modal scopes from one complete native commit witness", () => {
    const applied = nativeModalApplied(nativeModalGeometry);
    const scoped = bindNativeBenchmarkModalScope(applied, 4);

    expect(scoped).toBe(applied);
    expect(scoped.transaction).toBe(applied.transaction);
    expect(scoped.geometry?.witness).toEqual(nativeModalWitness);
    expect(scoped.geometry?.placements[0]?.modalScope).toEqual(nativeModalTarget);
    expect(scoped.geometry?.hitRegions?.[0]?.modalScope).toEqual(nativeModalTarget);
  });

  it("rejects malformed, partial, and conflicting W07 modal evidence", () => {
    const missing = nativeModalApplied(
      Object.freeze({
        ...nativeModalGeometry,
        hitRegions: Object.freeze([{ ...nativeModalHitRegion, modalScope: undefined }]),
        placements: Object.freeze([{ ...nativeModalPlacement, modalScope: undefined }]),
      }),
    );
    expect(() => bindNativeBenchmarkModalScope(missing, 4)).toThrow("missing modal scopes");

    const witnessMismatch = nativeModalApplied(
      Object.freeze({
        ...nativeModalGeometry,
        witness: Object.freeze({ ...nativeModalWitness, transaction: "2" }),
      }),
    );
    expect(() => bindNativeBenchmarkModalScope(witnessMismatch, 4)).toThrow(
      "witness matching its applied commit",
    );

    const partial = nativeModalApplied(
      Object.freeze({
        ...nativeModalGeometry,
        hitRegions: Object.freeze([{ ...nativeModalHitRegion, modalScope: undefined }]),
      }),
    );
    expect(() => bindNativeBenchmarkModalScope(partial, 4)).toThrow("partial modal scopes");

    const conflicting = nativeModalApplied(
      Object.freeze({
        ...nativeModalGeometry,
        hitRegions: Object.freeze([
          {
            ...nativeModalHitRegion,
            modalScope: { ...nativeModalTarget, generation: "2" },
          },
        ]),
        placements: Object.freeze([{ ...nativeModalPlacement, modalScope: nativeModalTarget }]),
      }),
    );
    expect(() => bindNativeBenchmarkModalScope(conflicting, 4)).toThrow("conflicting modal scope");

    for (const target of [
      { ...nativeModalTarget, node: "5" },
      { ...nativeModalTarget, generation: "2" },
      { ...nativeModalTarget, nativeNode: "5" },
    ]) {
      const mismatched = nativeModalApplied(
        Object.freeze({
          ...nativeModalGeometry,
          hitRegions: Object.freeze([{ ...nativeModalHitRegion, target }]),
        }),
      );
      expect(() => bindNativeBenchmarkModalScope(mismatched, 4)).toThrow("native benchmark modal");
    }
  });
});
