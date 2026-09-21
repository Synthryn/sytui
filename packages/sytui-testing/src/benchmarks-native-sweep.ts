import { BenchmarkFailure, type BenchmarkPhase } from "./benchmarks.ts";
import {
  nativeContext,
  nativeTreeBatches,
  nativeUpdateBatches,
  W02_NODE_COUNT,
  type NativeTreeSweep,
} from "./benchmarks-native-support.ts";
import {
  runAttestedNativeWorkerCampaign,
  type NativeWorkerCampaignManager,
} from "./benchmarks-native-worker.ts";

interface NativeTreeSweepPlan {
  readonly baseCommitCount: number;
  readonly batches: readonly Readonly<{
    readonly bytes: Uint8Array;
    readonly context: ReturnType<typeof nativeContext>;
  }>[];
  readonly requestedHandleRange: Readonly<{
    readonly first: number | null;
    readonly last: number | null;
  }>;
  readonly requestedMutations: number;
}

function planNativeTreeSweep(mutationCount: number, transaction: number): NativeTreeSweepPlan {
  const batches: Array<{
    readonly bytes: Uint8Array;
    readonly context: ReturnType<typeof nativeContext>;
  }> = [];
  let nextTransaction = transaction;
  const baseBatches = nativeTreeBatches(
    W02_NODE_COUNT,
    nextTransaction,
    (node) => `node-${node - 1}`,
  );
  for (const batch of baseBatches) {
    batches.push({
      bytes: batch,
      context: nativeContext("1", "1", 120, 40, "w02-base"),
    });
    nextTransaction += 1;
  }
  const updateBatches = nativeUpdateBatches(
    mutationCount,
    nextTransaction,
    (node) => `changed-${node - 2}`,
  );
  let requestedMutations = 0;
  let firstHandle: number | null = null;
  let lastHandle: number | null = null;
  for (const batch of updateBatches) {
    if (
      batch.operationCount <= 0 ||
      batch.firstHandle !== requestedMutations + 2 ||
      batch.lastHandle !== batch.firstHandle + batch.operationCount - 1
    ) {
      throw new BenchmarkFailure(
        "SYTUI_BENCHMARK_WORKLOAD_FAILED",
        "native W02 mutation request range was not contiguous",
      );
    }
    firstHandle ??= batch.firstHandle;
    lastHandle = batch.lastHandle;
    requestedMutations += batch.operationCount;
    batches.push({
      bytes: batch.bytes,
      context: nativeContext("2", "1", 120, 40, "w02-mutation"),
    });
    nextTransaction += 1;
  }
  if (requestedMutations !== mutationCount) {
    throw new BenchmarkFailure(
      "SYTUI_BENCHMARK_WORKLOAD_FAILED",
      `native W02 admitted ${requestedMutations} mutations, expected ${mutationCount}`,
    );
  }
  return Object.freeze({
    baseCommitCount: baseBatches.length,
    batches: Object.freeze(batches),
    requestedHandleRange: Object.freeze({ first: firstHandle, last: lastHandle }),
    requestedMutations,
  });
}

function completeNativeTreeSweep(
  plan: NativeTreeSweepPlan,
  scenario: ReturnType<typeof runAttestedNativeWorkerCampaign>[number],
): NativeTreeSweep {
  return Object.freeze({
    baseCommitCount: plan.baseCommitCount,
    commits: scenario.commits,
    requestedHandleRange: plan.requestedHandleRange,
    requestedMutations: plan.requestedMutations,
    workerArtifactHash: scenario.artifactHash,
    workerBuildDigest: scenario.buildDigest,
    workerEvidence: scenario.workerEvidence,
    excludedMicros: scenario.excludedMicros,
  });
}

export function nativeTreeSweepCampaign(
  mutationCounts: readonly number[],
  transaction: number,
  phases: Record<BenchmarkPhase, number>,
  workerManager?: NativeWorkerCampaignManager,
): readonly NativeTreeSweep[] {
  const plans = mutationCounts.map((mutationCount) =>
    planNativeTreeSweep(mutationCount, transaction),
  );
  const scenarios =
    workerManager?.runCampaign(
      plans.map((plan) => plan.batches),
      "W02",
    ) ??
    runAttestedNativeWorkerCampaign(
      plans.map((plan) => plan.batches),
      "W02",
    );
  phases["native-completion"] += scenarios.reduce(
    (total, scenario) =>
      total +
      scenario.workerEvidence.reduce(
        (scenarioTotal, evidence) => scenarioTotal + evidence.workerPhases.totalMicros,
        0,
      ),
    0,
  );
  if (scenarios.length !== plans.length) {
    throw new BenchmarkFailure(
      "SYTUI_BENCHMARK_INVALID_MEASUREMENT",
      "native W02 worker campaign did not return every sweep",
    );
  }
  return Object.freeze(
    plans.map((plan, index) => {
      const scenario = scenarios[index];
      if (scenario === undefined) {
        throw new BenchmarkFailure(
          "SYTUI_BENCHMARK_INVALID_MEASUREMENT",
          "native W02 worker campaign omitted a sweep",
        );
      }
      return completeNativeTreeSweep(plan, scenario);
    }),
  );
}

export function nativeTreeSweep(
  mutationCount: number,
  transaction: number,
  phases: Record<BenchmarkPhase, number>,
  _nowMicros: () => number,
): NativeTreeSweep {
  const [result] = nativeTreeSweepCampaign([mutationCount], transaction, phases);
  if (result === undefined) {
    throw new BenchmarkFailure(
      "SYTUI_BENCHMARK_INVALID_MEASUREMENT",
      "native W02 worker sweep did not complete",
    );
  }
  return result;
}
