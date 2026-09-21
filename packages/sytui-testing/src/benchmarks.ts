import { cpus, totalmem } from "node:os";
import { performance } from "node:perf_hooks";

import {
  serializeCanonicalJson,
  sha256Text,
  validateContractValue,
  type BenchmarkEnvironment,
  type BenchmarkResult,
  type ContractResult,
  type JsonValue,
} from "@sytui/spec";
import { loadNativeBinding, type NativeArtifactIdentity } from "@sytui/host-node";

import {
  addCounters,
  averageCounters,
  averagePhases,
  boundedCount,
  emptyCounters,
  emptyPhases,
  executeWorkload,
  hashJson,
  percentile,
  type WorkloadExecution,
} from "./benchmarks-workloads.ts";
import { validateNativeCompletionEvidence } from "./benchmarks-native-completion.ts";
import {
  createNativeWorkerCampaignManager,
  validateNativeWorkerEvidence,
  type NativeWorkerCampaignManager,
} from "./benchmarks-native-worker.ts";

export const BENCHMARK_REVISION = "0.1" as const;
/** Phase names distinguish native completion subphases from TS pipeline phases. */
export const BENCHMARK_PHASE_REVISION = "0.4" as const;
/** Resource counters remain host-process scoped; helper work is attested separately. */
export const BENCHMARK_RESOURCE_SCOPE = "host-process-only" as const;

export type TierAWorkload = "W00" | "W01" | "W02" | "W03" | "W04" | "W07" | "W08" | "W09";

export const TIER_A_WORKLOADS: readonly TierAWorkload[] = Object.freeze([
  "W00",
  "W01",
  "W02",
  "W03",
  "W04",
  "W07",
  "W08",
  "W09",
]);

export type BenchmarkPhase =
  | "admission"
  | "layout"
  | "unicode"
  | "composition"
  | "interaction"
  | "adapter"
  | "native-completion"
  | "native-scheduling-wait"
  | "native-completion-drain"
  | "native-frame-projection"
  | "native-input"
  | "native-output";

export interface BenchmarkCounters {
  readonly nodesVisited: number;
  readonly cellsScanned: number;
  readonly queuePeak: number;
  readonly allocations: number;
  readonly bytes: number;
  readonly writeCalls: number;
  readonly changedCells: number;
}

export interface BenchmarkMeasurement {
  readonly phaseRevision: typeof BENCHMARK_PHASE_REVISION;
  readonly workloadId: TierAWorkload;
  readonly variant: string;
  readonly result: BenchmarkResult;
  readonly completionEvidence?: readonly JsonValue[];
  readonly phases: Readonly<Record<BenchmarkPhase, number>>;
  readonly counters: BenchmarkCounters;
  readonly samplesMicros: readonly number[];
  /** Startup/shutdown time excluded from sample timings. */
  readonly excludedMicros: number;
}

export type BenchmarkRecord = BenchmarkResult;

export interface TierABenchmarkReport {
  readonly benchmarkRevision: typeof BENCHMARK_REVISION;
  readonly phaseRevision: typeof BENCHMARK_PHASE_REVISION;
  readonly tier: "A";
  readonly environment: BenchmarkEnvironment;
  readonly dedicatedHost: false;
  readonly wallTimeBudgetsEnforced: false;
  readonly artifactHash: string;
  readonly correctnessHash: string;
  readonly measurements: readonly BenchmarkMeasurement[];
  readonly resourceScope: typeof BENCHMARK_RESOURCE_SCOPE;
}

export interface BenchmarkEnvironmentOptions {
  readonly environmentId?: string;
  readonly os?: string;
  readonly architecture?: string;
  readonly cpu?: string;
  readonly memoryBytes?: number;
  readonly runtime?: string;
  readonly compiler?: string;
  readonly powerPolicy?: string;
  readonly routeHash?: string;
  readonly artifactHash?: string;
  readonly clock?: string;
}

export interface BenchmarkRunOptions {
  readonly workloads?: readonly TierAWorkload[];
  readonly samples?: number;
  readonly warmup?: number;
  readonly environment?: BenchmarkEnvironmentOptions;
  readonly adapterProbe?: BenchmarkAdapterProbe;
  /**
   * Supplies monotonic microseconds for hermetic benchmark evidence. The
   * default is the process monotonic clock and is intended for diagnostics.
   */
  readonly nowMicros?: () => number;
  /**
   * Resource sampling is opt-in for deterministic runs. The default preserves
   * the diagnostic RSS and CPU counters used by the original Tier A harness.
   */
  readonly sampleResources?: boolean;
}

export interface BenchmarkAdapterResult {
  readonly correctness: JsonValue;
  readonly counters: BenchmarkCounters;
}

export type BenchmarkAdapterProbe = (nodeCount: number) => BenchmarkAdapterResult;

export class BenchmarkFailure extends Error {
  readonly code:
    | "SYTUI_BENCHMARK_ADAPTER_UNAVAILABLE"
    | "SYTUI_BENCHMARK_CORRECTNESS_MISMATCH"
    | "SYTUI_BENCHMARK_INVALID_MEASUREMENT"
    | "SYTUI_BENCHMARK_WORKLOAD_FAILED";

  constructor(code: BenchmarkFailure["code"], message: string) {
    super(message);
    this.name = "BenchmarkFailure";
    this.code = code;
  }
}

const PHASES: readonly BenchmarkPhase[] = Object.freeze([
  "admission",
  "layout",
  "unicode",
  "composition",
  "interaction",
  "adapter",
  "native-completion",
  "native-scheduling-wait",
  "native-completion-drain",
  "native-frame-projection",
  "native-input",
  "native-output",
]);

const ZERO_HASH = "0".repeat(64);

function verifiedNativeBenchmarkIdentity(): NativeArtifactIdentity {
  const identity = loadNativeBinding().artifactIdentity;
  if (identity === undefined) {
    throw new BenchmarkFailure(
      "SYTUI_BENCHMARK_WORKLOAD_FAILED",
      "native benchmark binding did not expose verified artifact identity",
    );
  }
  return identity;
}

function wallClockMicros(): number {
  return Math.max(0, Math.round(performance.now() * 1000));
}

export function createBenchmarkEnvironment(
  options: BenchmarkEnvironmentOptions = {},
): BenchmarkEnvironment {
  const identity = verifiedNativeBenchmarkIdentity();
  const cpu = cpus()[0]?.model ?? "unknown cpu";
  const nodeVersion = process.versions.node;
  if (options.artifactHash !== undefined && options.artifactHash !== identity.sha256) {
    throw new BenchmarkFailure(
      "SYTUI_BENCHMARK_INVALID_MEASUREMENT",
      "benchmark artifactHash must match the verified native artifact",
    );
  }
  if (options.compiler !== undefined && options.compiler !== identity.compiler) {
    throw new BenchmarkFailure(
      "SYTUI_BENCHMARK_INVALID_MEASUREMENT",
      "benchmark compiler must match the verified native toolchain",
    );
  }
  if (options.routeHash !== undefined && options.routeHash !== identity.routeHash) {
    throw new BenchmarkFailure(
      "SYTUI_BENCHMARK_INVALID_MEASUREMENT",
      "benchmark routeHash must match the verified native session route",
    );
  }
  return Object.freeze({
    environmentId: options.environmentId ?? "local-undedicated",
    os: options.os ?? `${process.platform} ${process.release.name}`,
    architecture: options.architecture ?? process.arch,
    cpu: options.cpu ?? cpu,
    memoryBytes: options.memoryBytes ?? totalmem(),
    runtime: options.runtime ?? `Node ${nodeVersion}`,
    compiler: identity.compiler,
    powerPolicy: options.powerPolicy ?? "undetermined",
    routeHash: identity.routeHash,
    artifactHash: identity.sha256,
    clock: options.clock ?? "performance.now monotonic; no wall-time gate",
  });
}

export function validateBenchmarkRecord(record: BenchmarkResult): ContractResult<BenchmarkResult> {
  const validated = validateContractValue("BenchmarkResult", record);
  if (!validated.ok) return validated;
  return Object.freeze({ ok: true as const, value: record });
}

export function runTierABenchmarks(options: BenchmarkRunOptions = {}): TierABenchmarkReport {
  const workloads = options.workloads ?? TIER_A_WORKLOADS;
  if (workloads.length === 0 || workloads.length > TIER_A_WORKLOADS.length) {
    throw new BenchmarkFailure(
      "SYTUI_BENCHMARK_INVALID_MEASUREMENT",
      `workloads must contain one through ${TIER_A_WORKLOADS.length} entries`,
    );
  }
  for (let index = 0; index < workloads.length; index += 1) {
    if (workloads.indexOf(workloads[index]) !== index) {
      throw new BenchmarkFailure(
        "SYTUI_BENCHMARK_INVALID_MEASUREMENT",
        "workloads must not contain duplicate IDs",
      );
    }
  }
  const samples = boundedCount(options.samples ?? 3, "samples", 1, 100);
  const warmup = boundedCount(options.warmup ?? 1, "warmup", 0, 10);
  const nowMicros = options.nowMicros ?? wallClockMicros;
  const sampleResources = options.sampleResources ?? true;
  const environment = createBenchmarkEnvironment(options.environment);
  const validEnvironment = validateContractValue("BenchmarkEnvironment", environment);
  if (!validEnvironment.ok) {
    throw new BenchmarkFailure(
      "SYTUI_BENCHMARK_INVALID_MEASUREMENT",
      `benchmark environment is invalid: ${validEnvironment.error.code}`,
    );
  }
  const measurements: BenchmarkMeasurement[] = [];
  let workerManager: NativeWorkerCampaignManager | undefined;
  try {
    workerManager = workloads.some((workload) => workload === "W02" || workload === "W08")
      ? createNativeWorkerCampaignManager()
      : undefined;

    for (const workloadId of workloads) {
      if (!TIER_A_WORKLOADS.includes(workloadId)) {
        throw new BenchmarkFailure(
          "SYTUI_BENCHMARK_INVALID_MEASUREMENT",
          `unsupported Tier A workload ${workloadId}`,
        );
      }
      if (workloadId === "W09" && options.adapterProbe === undefined) {
        throw new BenchmarkFailure(
          "SYTUI_BENCHMARK_ADAPTER_UNAVAILABLE",
          "W09 requires the native JSX adapter probe",
        );
      }
      measurements.push(
        measureWorkload(
          workloadId,
          samples,
          warmup,
          options.adapterProbe,
          environment.environmentId,
          environment.artifactHash,
          nowMicros,
          sampleResources,
          workerManager,
        ),
      );
    }

    const correctnessPayload: JsonValue = measurements.map((measurement) => ({
      result: measurement.result.correctnessHash,
      workloadId: measurement.workloadId,
      variant: measurement.variant,
    }));
    const correctnessHash = sha256Text(serializeCanonicalJson(correctnessPayload));
    return Object.freeze({
      benchmarkRevision: BENCHMARK_REVISION,
      phaseRevision: BENCHMARK_PHASE_REVISION,
      tier: "A",
      environment,
      dedicatedHost: false,
      wallTimeBudgetsEnforced: false,
      artifactHash: environment.artifactHash,
      correctnessHash,
      measurements: Object.freeze(measurements),
      resourceScope: BENCHMARK_RESOURCE_SCOPE,
    });
  } finally {
    workerManager?.close();
  }
}

interface CompletionEvidenceState {
  evidence?: JsonValue[];
  fingerprint?: string;
  mode?: "enabled" | "disabled";
  shape?: string;
}

function recordCompletionEvidence(
  workloadId: TierAWorkload,
  execution: WorkloadExecution,
  artifactHash: string,
  state: CompletionEvidenceState,
): void {
  if (execution.completionEvidence === undefined) {
    if (state.mode === "enabled") {
      throw new BenchmarkFailure(
        "SYTUI_BENCHMARK_INVALID_MEASUREMENT",
        `${workloadId} completion evidence was missing in a later sample`,
      );
    }
    state.mode = "disabled";
    return;
  }
  if (state.mode === "disabled") {
    throw new BenchmarkFailure(
      "SYTUI_BENCHMARK_INVALID_MEASUREMENT",
      `${workloadId} completion evidence appeared after a disabled sample`,
    );
  }
  const workerEvidence = isWorkerEvidence(execution.completionEvidence);
  const identity = workerEvidence
    ? validateNativeWorkerEvidence(execution.completionEvidence, state.shape, state.fingerprint)
    : validateNativeCompletionEvidence(
        execution.completionEvidence,
        artifactHash,
        state.shape,
        state.fingerprint,
      );
  state.shape ??= identity.shape;
  state.fingerprint ??= identity.fingerprint;
  state.evidence ??= [];
  state.evidence.push(execution.completionEvidence);
  state.mode = "enabled";
}

function isWorkerEvidence(value: JsonValue | undefined): boolean {
  if (!isJsonArray(value) || value.length === 0) return false;
  return jsonSchema(value[0]) === "sytui.native-worker-completion:0.1";
}

function isJsonArray(value: JsonValue | undefined): value is readonly JsonValue[] {
  return Array.isArray(value);
}

function jsonSchema(value: unknown): string | undefined {
  if (value === undefined || value === null || typeof value !== "object") return undefined;
  if (Array.isArray(value)) return undefined;
  if (!("schema" in value)) return undefined;
  const schema = value.schema;
  return typeof schema === "string" ? schema : undefined;
}

function measureWorkload(
  workloadId: TierAWorkload,
  samples: number,
  warmup: number,
  adapterProbe: BenchmarkAdapterProbe | undefined,
  environmentId: string,
  artifactHash: string,
  nowMicros: () => number,
  sampleResources: boolean,
  workerManager: NativeWorkerCampaignManager | undefined,
): BenchmarkMeasurement {
  for (let index = 0; index < warmup; index += 1) {
    executeWorkload(workloadId, adapterProbe, nowMicros, workerManager);
  }

  const timings: number[] = [];
  const phaseTotals = emptyPhases();
  const counterTotals = emptyCounters();
  let correctnessHash: string | null = null;
  let variant = "default";
  const completionState: CompletionEvidenceState = {};
  let peakRss = 0;
  let cpuMicros = 0;
  let excludedMicros = 0;

  for (let index = 0; index < samples; index += 1) {
    const beforeCpu = sampleResources ? process.cpuUsage() : undefined;
    const beforeRss = sampleResources ? process.memoryUsage().rss : 0;
    const started = nowMicros();
    let execution: WorkloadExecution;
    try {
      execution = executeWorkload(workloadId, adapterProbe, nowMicros, workerManager);
    } catch (cause: unknown) {
      if (cause instanceof BenchmarkFailure) throw cause;
      const detail = cause instanceof Error ? cause.message : "unknown failure";
      throw new BenchmarkFailure(
        "SYTUI_BENCHMARK_WORKLOAD_FAILED",
        `${workloadId} failed: ${detail}`,
      );
    }
    const excludedSampleMicros = execution.excludedMicros ?? 0;
    if (!Number.isSafeInteger(excludedSampleMicros) || excludedSampleMicros < 0) {
      throw new BenchmarkFailure(
        "SYTUI_BENCHMARK_INVALID_MEASUREMENT",
        `${workloadId} reported invalid excluded startup time`,
      );
    }
    const elapsed = Math.max(0, Math.round(nowMicros() - started - excludedSampleMicros));
    excludedMicros += excludedSampleMicros;
    const afterCpu =
      sampleResources && beforeCpu !== undefined ? process.cpuUsage(beforeCpu) : null;
    const afterRss = sampleResources ? process.memoryUsage().rss : 0;
    timings.push(elapsed);
    peakRss = Math.max(peakRss, beforeRss, afterRss);
    if (afterCpu !== null) cpuMicros += afterCpu.user + afterCpu.system;
    variant = execution.variant;
    recordCompletionEvidence(workloadId, execution, artifactHash, completionState);
    for (const phaseName of PHASES) phaseTotals[phaseName] += execution.phases[phaseName];
    addCounters(counterTotals, execution.counters);

    const currentHash = hashJson(execution.correctness);
    if (correctnessHash === null) correctnessHash = currentHash;
    else if (correctnessHash !== currentHash) {
      throw new BenchmarkFailure(
        "SYTUI_BENCHMARK_CORRECTNESS_MISMATCH",
        `${workloadId} produced different correctness hashes across samples`,
      );
    }
  }

  const result: BenchmarkResult = {
    allocations: Math.max(0, Math.round(counterTotals.allocations / samples)),
    artifactHash,
    benchmarkRevision: BENCHMARK_REVISION,
    bytes: Math.max(0, Math.round(counterTotals.bytes / samples)),
    changedCells: Math.max(0, Math.round(counterTotals.changedCells / samples)),
    correctnessHash: correctnessHash ?? ZERO_HASH,
    cpuMicros: Math.max(0, cpuMicros),
    environmentId,
    maxMicros: percentile(timings, 1),
    p50Micros: percentile(timings, 0.5),
    p95Micros: percentile(timings, 0.95),
    p99Micros: percentile(timings, 0.99),
    queuePeak: counterTotals.queuePeak,
    rssBytes: peakRss,
    samples,
    status: "available",
    workloadId,
    writeCalls: Math.max(0, Math.round(counterTotals.writeCalls / samples)),
  };
  const valid = validateBenchmarkRecord(result);
  if (!valid.ok) {
    throw new BenchmarkFailure(
      "SYTUI_BENCHMARK_INVALID_MEASUREMENT",
      `${workloadId} produced an invalid BenchmarkResult: ${valid.error.code}`,
    );
  }
  return Object.freeze({
    phaseRevision: BENCHMARK_PHASE_REVISION,
    counters: averageCounters(counterTotals, samples),
    ...(completionState.evidence === undefined
      ? {}
      : { completionEvidence: completionState.evidence }),
    phases: averagePhases(phaseTotals, samples),
    result,
    samplesMicros: Object.freeze([...timings]),
    excludedMicros,
    variant,
    workloadId,
  });
}
