import { BenchmarkFailure, type BenchmarkPhase } from "./benchmarks.ts";
import {
  nativeContext,
  nativeTreeBatches,
  nativeUpdateBatches,
  W02_NODE_COUNT,
  type NativeTreeSweep,
} from "./benchmarks-native-support.ts";
import { runAttestedNativeWorkerScenario } from "./benchmarks-native-worker.ts";

export function nativeTreeSweep(
  mutationCount: number,
  transaction: number,
  phases: Record<BenchmarkPhase, number>,
  nowMicros: () => number,
): NativeTreeSweep {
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
  const started = nowMicros();
  const scenario = runAttestedNativeWorkerScenario(batches);
  phases["native-completion"] += Math.max(0, Math.round(nowMicros() - started));
  return Object.freeze({
    baseCommitCount: baseBatches.length,
    commits: scenario.commits,
    requestedHandleRange: Object.freeze({ first: firstHandle, last: lastHandle }),
    requestedMutations,
    workerArtifactHash: scenario.artifactHash,
    workerBuildDigest: scenario.buildDigest,
    workerEvidence: scenario.workerEvidence,
  });
}
