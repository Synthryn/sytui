import { BenchmarkFailure, type BenchmarkPhase } from "./benchmarks.ts";
import {
  nativeCommit,
  nativeContext,
  nativeTreeBatches,
  nativeUpdateBatches,
  withNativeSession,
  W02_NODE_COUNT,
  type NativeTreeSweep,
  type NativeWorkloadCommit,
} from "./benchmarks-native-support.ts";

export function nativeTreeSweep(
  mutationCount: number,
  transaction: number,
  phases: Record<BenchmarkPhase, number>,
  nowMicros: () => number,
): NativeTreeSweep {
  return withNativeSession((session) => {
    const commits: NativeWorkloadCommit[] = [];
    let nextTransaction = transaction;
    const baseBatches = nativeTreeBatches(
      W02_NODE_COUNT,
      nextTransaction,
      (node) => `node-${node - 1}`,
    );
    for (const batch of baseBatches) {
      commits.push(
        nativeCommit(
          session,
          batch,
          nativeContext("1", "1", 120, 40, "w02-base"),
          phases,
          nowMicros,
          { completionReceipts: true },
        ),
      );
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
      commits.push(
        nativeCommit(
          session,
          batch.bytes,
          nativeContext("2", "1", 120, 40, "w02-mutation"),
          phases,
          nowMicros,
          { completionReceipts: true },
        ),
      );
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
      commits: Object.freeze(commits),
      requestedHandleRange: Object.freeze({ first: firstHandle, last: lastHandle }),
      requestedMutations,
    });
  });
}
