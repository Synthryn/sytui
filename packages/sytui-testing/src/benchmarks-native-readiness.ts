import { BenchmarkFailure } from "./benchmarks.ts";

const NATIVE_MAX_READY_CHECKS = 1_000_000;
const NATIVE_READY_YIELD_INTERVAL = 128;
const NATIVE_WAIT_CELL = new Int32Array(new SharedArrayBuffer(4));

export interface NativeReadyReceipt {
  readonly readyEvents: number;
  readonly readinessReadCount: number;
  readonly firstReadyEdgeCount: number;
  readonly firstReadyEdgeMicros: number;
}

/** Collect readiness accounting only for explicitly enabled evidence receipts. */
export function waitForNativeReadyReceipt(
  ready: () => number,
  transaction: string,
  nowMicros: () => number,
  minimum = 1,
): NativeReadyReceipt {
  const started = nowMicros();
  let readinessReadCount = 0;
  for (let attempt = 0; attempt < NATIVE_MAX_READY_CHECKS; attempt += 1) {
    const count = ready();
    readinessReadCount += 1;
    if (count >= minimum) {
      const elapsed = Math.max(0, Math.round(nowMicros() - started));
      return Object.freeze({
        firstReadyEdgeCount: 1,
        firstReadyEdgeMicros: elapsed,
        readinessReadCount,
        readyEvents: count,
      });
    }
    if (attempt % NATIVE_READY_YIELD_INTERVAL === 0) Atomics.wait(NATIVE_WAIT_CELL, 0, 0, 1);
  }
  throw new BenchmarkFailure(
    "SYTUI_BENCHMARK_WORKLOAD_FAILED",
    `native benchmark ${transaction} did not become ready`,
  );
}
