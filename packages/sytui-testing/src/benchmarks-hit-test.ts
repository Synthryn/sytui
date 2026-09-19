import { performance } from "node:perf_hooks";
import {
  EventDispatcher,
  HitTester,
  PointerRouter,
  type HitRegion,
  type HitTestResult,
  type InteractionTarget,
} from "@sytui/core";
import type { JsonValue } from "@sytui/spec";

import { BenchmarkFailure } from "./benchmarks.ts";
import { hashJson, percentile, boundedCount } from "./benchmarks-workloads.ts";
import {
  NATIVE_MAX_NODES_PER_SESSION,
  fallbackRegions,
  nativeFixture,
  normalizedNativeHit,
  queryNative,
  type HitTestRegionCount,
  type NativeQuery,
  type NormalizedHit,
  type Probe,
} from "./benchmarks-hit-test-fixture.ts";

export const HIT_TEST_BENCHMARK_REVISION = "0.2" as const;
export const HIT_TEST_REGION_COUNTS = Object.freeze([1_000, 10_000] as const);

const DEFAULT_SAMPLES = 3;
const DEFAULT_WARMUP = 1;
const DEFAULT_QUERY_REPEATS = 8;
const MIN_TIMING_SAMPLES = 3;
const MAX_QUERY_REPEATS = 64;
function workloadFailure(message: string): never {
  throw new BenchmarkFailure("SYTUI_BENCHMARK_WORKLOAD_FAILED", message);
}

export interface HitTestBenchmarkOptions {
  readonly regionCounts?: readonly HitTestRegionCount[];
  readonly samples?: number;
  readonly warmup?: number;
  readonly queryRepeats?: number;
  readonly nowMicros?: () => number;
}

export interface HitTestBenchmarkMeasurement {
  readonly regionCount: HitTestRegionCount;
  readonly nativeRegionCount: number;
  readonly fallbackRegionCount: number;
  /** Logical regions covered by the partitioned native sessions. */
  readonly nativeSessionCount: number;
  readonly nativeWitnessRegionCount: number;
  readonly fallbackWitnessRegionCount: number;
  readonly workloadHash: string;
  readonly parityHash: string;
  readonly clipping: Readonly<{
    readonly insideTarget: string | null;
    readonly outsideTarget: string | null;
    readonly clippedTarget: string | null;
    readonly insideObserved: boolean;
    readonly outsideObserved: boolean;
    readonly clippedObserved: boolean;
    readonly parity: "native-receipts";
  }>;
  readonly roundedMask: Readonly<{
    readonly inside: boolean;
    readonly outside: boolean;
    readonly parity: "fallback-only";
  }>;
  readonly parity: Readonly<{
    readonly comparedQueries: number;
    readonly mismatches: number;
    readonly exactTargetOrder: boolean;
  }>;
  readonly features: Readonly<{
    readonly clipping: boolean;
    readonly roundedMasks: number;
    readonly roundedMaskParity: "fallback-only";
    readonly fallbackCapture: boolean;
    readonly nativeCapture: "unavailable";
  }>;
  readonly timingsMicros: Readonly<{
    /** Aggregate query timing across the partitioned native sessions. */
    readonly nativePartitionedAggregate: Readonly<{
      readonly p50: number;
      readonly p95: number;
      readonly samples: readonly number[];
    }>;
    readonly fallback: Readonly<{
      readonly p50: number;
      readonly p95: number;
      readonly samples: readonly number[];
    }>;
  }>;
  readonly timingComparison: Readonly<{
    readonly status: "not-directly-comparable";
    readonly reason: string;
  }>;
  readonly pointer: Readonly<{
    readonly fallbackPressTarget: string | null;
    readonly fallbackCapturedMoveTarget: string | null;
    readonly nativeMoveTarget: string | null;
    readonly nativeCaptured: boolean;
  }>;
}

export interface HitTestBenchmarkReport {
  readonly benchmarkRevision: typeof HIT_TEST_BENCHMARK_REVISION;
  readonly samples: number;
  readonly warmup: number;
  readonly queryRepeats: number;
  /** Maximum logical regions in one native session slice. */
  readonly nativeRegionLimit: number;
  readonly measurements: readonly HitTestBenchmarkMeasurement[];
  readonly decision: Readonly<{
    readonly action: "inconclusive";
    readonly reason: string;
  }>;
  readonly correctnessHash: string;
}

function normalizedFallbackHit(
  hit: HitTestResult | null,
  paintOrders: ReadonlyMap<string, number>,
): NormalizedHit | null {
  if (hit === null) return null;
  const paintOrder = paintOrders.get(
    `${hit.targetId.toString(10)}:${hit.visibleRect.column},${hit.visibleRect.row},${hit.visibleRect.width},${hit.visibleRect.height}`,
  );
  if (paintOrder === undefined)
    return workloadFailure("fallback hit omitted its selected target region");
  return Object.freeze({
    target: hit.targetId.toString(10),
    owner: hit.ownerId.toString(10),
    column: hit.column,
    row: hit.row,
    visibleRect: Object.freeze({ ...hit.visibleRect }),
    layer: hit.layer,
    paintOrder,
  });
}

function normalizedHitJson(hit: NormalizedHit | null): JsonValue {
  return hit === null
    ? null
    : {
        column: hit.column,
        layer: hit.layer,
        owner: hit.owner,
        paintOrder: hit.paintOrder,
        row: hit.row,
        target: hit.target,
        visibleRect: { ...hit.visibleRect },
      };
}

function queryFallback(tester: HitTester, probe: Probe): HitTestResult | null {
  const result = tester.hitTest(probe.column, probe.row);
  if (!result.ok)
    throw new BenchmarkFailure("SYTUI_BENCHMARK_WORKLOAD_FAILED", result.error.remedy);
  return result.value;
}

function registerTarget(
  dispatcher: EventDispatcher,
  nodeId: bigint,
  parentId: bigint | null,
): void {
  const target: InteractionTarget = {
    nodeId,
    parentId,
    layer: "content",
    visible: true,
    pointerEvents: "auto",
    focusable: false,
    disabled: false,
  };
  const result = dispatcher.registerTarget(target);
  if (!result.ok)
    throw new BenchmarkFailure("SYTUI_BENCHMARK_WORKLOAD_FAILED", result.error.remedy);
}

function pointerProof(
  tester: HitTester,
  regions: readonly HitRegion[],
  probes: readonly Probe[],
  nativeMove: NativeQuery | null,
): HitTestBenchmarkMeasurement["pointer"] {
  const first = probes.find((probe) => probe.label === "middle");
  const middle = probes.find((probe) => probe.label === "last");
  if (first === undefined || middle === undefined) {
    return workloadFailure("pointer fixture omitted move probes");
  }
  const firstHit = queryFallback(tester, first);
  if (firstHit === null) return workloadFailure("fallback pointer press did not hit a target");
  const dispatcher = new EventDispatcher();
  registerTarget(dispatcher, 1n, null);
  registerTarget(dispatcher, firstHit.targetId, 1n);
  const router = new PointerRouter(tester, dispatcher);
  const press = router.press({
    kind: "pointer",
    pointerId: 7,
    phase: "press",
    column: first.column,
    row: first.row,
    gesture: "drag",
    button: "primary",
  });
  if (!press.ok) throw new BenchmarkFailure("SYTUI_BENCHMARK_WORKLOAD_FAILED", press.error.remedy);
  const captured = router.capture(7, firstHit.targetId);
  if (!captured.ok)
    throw new BenchmarkFailure("SYTUI_BENCHMARK_WORKLOAD_FAILED", captured.error.remedy);
  const move = router.move({
    kind: "pointer",
    pointerId: 7,
    phase: "move",
    column: middle.column,
    row: middle.row,
    gesture: "drag",
    button: "primary",
  });
  if (!move.ok) throw new BenchmarkFailure("SYTUI_BENCHMARK_WORKLOAD_FAILED", move.error.remedy);
  const nativeMoveHit = normalizedNativeHit(nativeMove, middle);
  return Object.freeze({
    fallbackPressTarget: press.value.targetId?.toString(10) ?? null,
    fallbackCapturedMoveTarget: move.value.targetId?.toString(10) ?? null,
    nativeMoveTarget: nativeMoveHit?.target ?? null,
    nativeCaptured: nativeMove?.receipt.captured ?? false,
  });
}

function measureQueries<Value>(
  nowMicros: () => number,
  work: () => Value,
): { readonly value: Value; readonly micros: number } {
  const started = nowMicros();
  const value = work();
  return Object.freeze({ value, micros: Math.max(0, Math.round(nowMicros() - started)) });
}

function runQueries(
  queryRepeats: number,
  probes: readonly Probe[],
  query: (probe: Probe) => NormalizedHit | null,
): string {
  let checksum = 0n;
  for (let repeat = 0; repeat < queryRepeats; repeat += 1) {
    for (const probe of probes) {
      const hit = query(probe);
      checksum =
        (checksum * 31n + BigInt(hit === null ? 0 : Number(hit.target) + hit.paintOrder)) &
        ((1n << 64n) - 1n);
    }
  }
  return checksum.toString(10);
}

function workloadValue(
  regionCount: HitTestRegionCount,
  nativeRegionCount: number,
  nativeSessionCount: number,
  nativeWitnessRegionCount: number,
  fallbackRegionCount: number,
  probes: readonly Probe[],
  queryRepeats: number,
): JsonValue {
  return {
    benchmarkRevision: HIT_TEST_BENCHMARK_REVISION,
    fallbackRegionCount,
    features: {
      clipping: true,
      clippingCorpus: "native-receipts",
      fallbackCapture: true,
      nativeCapture: "unavailable",
      roundedMaskParity: "fallback-only",
    },
    nativeRegionCount,
    nativeSessionCount,
    nativeWitnessRegionCount,
    probes: probes.map((probe) => ({ ...probe })),
    regionCount,
    repeats: queryRepeats,
  };
}

function fallbackRoundedMaskProof(): Readonly<{
  readonly inside: boolean;
  readonly outside: boolean;
}> {
  const tester = new HitTester();
  const replaced = tester.replace([
    {
      targetId: 900_000n,
      ownerId: 900_000n,
      rect: { column: 0, row: 0, width: 3, height: 3 },
      layer: "content",
      paintOrder: 1,
      visible: true,
      pointerEvents: "auto",
      roundedMask: {
        bounds: { column: 0, row: 0, width: 3, height: 3 },
        shapeGeneration: "1",
        data: [0, 255, 0, 255, 255, 255, 0, 255, 0],
      },
    },
  ]);
  if (!replaced.ok) return workloadFailure(replaced.error.remedy);
  const inside = tester.hitTest(1, 1);
  const outside = tester.hitTest(0, 0);
  if (!inside.ok || !outside.ok) return workloadFailure("fallback rounded-mask proof query failed");
  return Object.freeze({
    inside: inside.value?.targetId === 900_000n,
    outside: outside.value === null,
  });
}

function clippingEvidence(
  fixture: ReturnType<typeof nativeFixture>,
  tester: HitTester,
  paintOrders: ReadonlyMap<string, number>,
  probes: readonly Probe[],
): Readonly<{
  readonly insideTarget: string | null;
  readonly outsideTarget: string | null;
  readonly clippedTarget: string | null;
  readonly insideObserved: boolean;
  readonly outsideObserved: boolean;
  readonly clippedObserved: boolean;
  readonly parity: "native-receipts";
}> {
  const insideProbe = probes.find((probe) => probe.label === "clip-inside");
  const outsideProbe = probes.find((probe) => probe.label === "outside");
  const clippedProbe = probes.find((probe) => probe.label === "clipped");
  if (insideProbe === undefined || outsideProbe === undefined || clippedProbe === undefined) {
    return workloadFailure("native clipping fixture omitted a boundary probe");
  }
  const nativeInside = normalizedNativeHit(queryNative(fixture, insideProbe), insideProbe);
  const nativeOutside = normalizedNativeHit(queryNative(fixture, outsideProbe), outsideProbe);
  const nativeClipped = normalizedNativeHit(queryNative(fixture, clippedProbe), clippedProbe);
  const fallbackInside = normalizedFallbackHit(queryFallback(tester, insideProbe), paintOrders);
  const fallbackOutside = normalizedFallbackHit(queryFallback(tester, outsideProbe), paintOrders);
  const fallbackClipped = normalizedFallbackHit(queryFallback(tester, clippedProbe), paintOrders);
  const equal = (left: NormalizedHit | null, right: NormalizedHit | null): boolean =>
    JSON.stringify(normalizedHitJson(left)) === JSON.stringify(normalizedHitJson(right));
  return Object.freeze({
    insideTarget: nativeInside?.target ?? null,
    outsideTarget: nativeOutside?.target ?? null,
    clippedTarget: nativeClipped?.target ?? null,
    insideObserved: equal(nativeInside, fallbackInside),
    outsideObserved: equal(nativeOutside, fallbackOutside),
    clippedObserved: equal(nativeClipped, fallbackClipped),
    parity: "native-receipts",
  });
}

function timedQueries(
  fixture: ReturnType<typeof nativeFixture>,
  tester: HitTester,
  paintOrders: ReadonlyMap<string, number>,
  probes: readonly Probe[],
  queryRepeats: number,
  warmup: number,
  samples: number,
  nowMicros: () => number,
): Readonly<{ readonly native: readonly number[]; readonly fallback: readonly number[] }> {
  const measuredNative: number[] = [];
  const measuredFallback: number[] = [];
  const runNative = (): string =>
    runQueries(queryRepeats, probes, (probe) =>
      normalizedNativeHit(queryNative(fixture, probe), probe),
    );
  const runFallback = (): string =>
    runQueries(queryRepeats, probes, (probe) =>
      normalizedFallbackHit(queryFallback(tester, probe), paintOrders),
    );
  for (let index = 0; index < warmup; index += 1) {
    runNative();
    runFallback();
  }
  for (let index = 0; index < samples; index += 1) {
    measuredNative.push(measureQueries(nowMicros, runNative).micros);
    measuredFallback.push(measureQueries(nowMicros, runFallback).micros);
  }
  return Object.freeze({ native: measuredNative, fallback: measuredFallback });
}

function runMeasurement(
  regionCount: HitTestRegionCount,
  samples: number,
  warmup: number,
  queryRepeats: number,
  nowMicros: () => number,
): HitTestBenchmarkMeasurement {
  const fixture = nativeFixture(regionCount);
  try {
    const regions = fallbackRegions(fixture.slices, regionCount);
    const tester = new HitTester({ maxRegions: regions.length });
    const replaced = tester.replace(regions);
    if (!replaced.ok) return workloadFailure(replaced.error.remedy);
    const probes = fixture.probes;
    const paintOrders = new Map<string, number>();
    for (const region of regions) {
      const rects = [region.rect, region.clipRect].filter(
        (rect): rect is NonNullable<HitRegion["clipRect"]> => rect !== null && rect !== undefined,
      );
      for (const rect of rects) {
        paintOrders.set(
          `${region.targetId.toString(10)}:${rect.column},${rect.row},${rect.width},${rect.height}`,
          region.paintOrder,
        );
      }
    }
    const parity: JsonValue[] = [];
    let mismatches = 0;
    for (const probe of probes) {
      const nativeHit = normalizedNativeHit(queryNative(fixture, probe), probe);
      const fallbackHit = normalizedFallbackHit(queryFallback(tester, probe), paintOrders);
      const nativeJson = normalizedHitJson(nativeHit);
      const fallbackJson = normalizedHitJson(fallbackHit);
      if (JSON.stringify(nativeJson) !== JSON.stringify(fallbackJson)) mismatches += 1;
      parity.push({
        label: probe.label,
        native: nativeJson,
        fallback: fallbackJson,
      });
    }
    const clipping = clippingEvidence(fixture, tester, paintOrders, probes);
    const moveProbe = probes.find((probe) => probe.label === "last");
    if (moveProbe === undefined)
      return workloadFailure("pointer fixture omitted its native move probe");
    const nativeMove = queryNative(fixture, moveProbe);
    const pointer = pointerProof(tester, regions, probes, nativeMove);
    const roundedMask = fallbackRoundedMaskProof();
    const workloadHash = hashJson(
      workloadValue(
        regionCount,
        fixture.regionCount,
        fixture.slices.length,
        fixture.witnessRegionCount,
        regionCount,
        probes,
        queryRepeats,
      ),
    );
    const parityHash = hashJson({ parity, clipping, pointer, roundedMask });
    const timed = timedQueries(
      fixture,
      tester,
      paintOrders,
      probes,
      queryRepeats,
      warmup,
      samples,
      nowMicros,
    );
    return Object.freeze({
      regionCount,
      nativeRegionCount: fixture.regionCount,
      fallbackRegionCount: regionCount,
      nativeSessionCount: fixture.slices.length,
      nativeWitnessRegionCount: fixture.witnessRegionCount,
      fallbackWitnessRegionCount: regions.length,
      workloadHash,
      parityHash,
      clipping,
      roundedMask: Object.freeze({ ...roundedMask, parity: "fallback-only" }),
      parity: Object.freeze({
        comparedQueries: probes.length,
        mismatches,
        exactTargetOrder: mismatches === 0,
      }),
      features: Object.freeze({
        clipping: clipping.insideObserved && clipping.outsideObserved && clipping.clippedObserved,
        roundedMasks: regions.filter(
          (region) => region.roundedMask !== undefined && region.roundedMask !== null,
        ).length,
        roundedMaskParity: "fallback-only",
        fallbackCapture: pointer.fallbackCapturedMoveTarget === pointer.fallbackPressTarget,
        nativeCapture: "unavailable",
      }),
      timingsMicros: Object.freeze({
        nativePartitionedAggregate: Object.freeze({
          p50: percentile(timed.native, 0.5),
          p95: percentile(timed.native, 0.95),
          samples: Object.freeze(timed.native),
        }),
        fallback: Object.freeze({
          p50: percentile(timed.fallback, 0.5),
          p95: percentile(timed.fallback, 0.95),
          samples: Object.freeze(timed.fallback),
        }),
      }),
      timingComparison: Object.freeze({
        status: "not-directly-comparable",
        reason: `nativePartitionedAggregate aggregates ${String(fixture.slices.length)} native session slices while fallback uses one TypeScript hit map`,
      }),
      pointer,
    });
  } finally {
    for (const slice of fixture.slices) slice.session.dispose();
  }
}

export function runHitTestBenchmarks(
  options: HitTestBenchmarkOptions = {},
): HitTestBenchmarkReport {
  const regionCounts = options.regionCounts ?? HIT_TEST_REGION_COUNTS;
  if (regionCounts.length === 0 || regionCounts.length > HIT_TEST_REGION_COUNTS.length) {
    throw new BenchmarkFailure(
      "SYTUI_BENCHMARK_INVALID_MEASUREMENT",
      "hit-test regionCounts must contain one or two entries",
    );
  }
  for (const count of regionCounts) {
    if (!HIT_TEST_REGION_COUNTS.includes(count)) {
      throw new BenchmarkFailure(
        "SYTUI_BENCHMARK_INVALID_MEASUREMENT",
        `unsupported hit-test region count ${String(count)}`,
      );
    }
  }
  const samples = boundedCount(
    options.samples ?? DEFAULT_SAMPLES,
    "samples",
    MIN_TIMING_SAMPLES,
    10,
  );
  const warmup = boundedCount(options.warmup ?? DEFAULT_WARMUP, "warmup", 0, 3);
  const queryRepeats = boundedCount(
    options.queryRepeats ?? DEFAULT_QUERY_REPEATS,
    "queryRepeats",
    1,
    MAX_QUERY_REPEATS,
  );
  const nowMicros = options.nowMicros ?? (() => Math.round(performance.now() * 1_000));
  const measurements = regionCounts.map((regionCount) =>
    runMeasurement(regionCount, samples, warmup, queryRepeats, nowMicros),
  );
  return Object.freeze({
    benchmarkRevision: HIT_TEST_BENCHMARK_REVISION,
    samples,
    warmup,
    queryRepeats,
    nativeRegionLimit: NATIVE_MAX_NODES_PER_SESSION,
    measurements: Object.freeze(measurements),
    decision: Object.freeze({
      action: "inconclusive",
      reason:
        "No optimization conclusion: native rounded-mask and pointer-capture witnesses are unavailable, and partitioned native timing is not directly comparable with the single fallback map.",
    }),
    correctnessHash: hashJson(
      measurements.map((measurement) => ({
        parity: measurement.parity,
        parityHash: measurement.parityHash,
        regionCount: measurement.regionCount,
        workloadHash: measurement.workloadHash,
      })),
    ),
  });
}
