import { performance } from "node:perf_hooks";

/** Maximum retained input-to-frame samples for one observer. */
export const MAX_COMPONENT_TEST_PERFORMANCE_SAMPLES = 256;

export type ComponentTestPerformanceInputKind =
  | "keyboard"
  | "pointer"
  | "text"
  | "paste"
  | "resize"
  | "other";

export interface ComponentTestPerformanceSample {
  readonly kind: ComponentTestPerformanceInputKind;
  readonly handled: boolean;
  readonly frame: string | null;
  readonly latencyMicros: number;
}

export interface ComponentTestPerformanceSnapshot {
  readonly bytes: number;
  readonly commits: number;
  readonly inputToFrame: readonly ComponentTestPerformanceSample[];
  readonly inputToFrameMicros: readonly number[];
  readonly writeCalls: number;
  readonly writeBytes: number;
  readonly fullClears: number;
  readonly changedCells: number;
  readonly queuePeak: number;
  readonly resetCount: number;
  readonly disposed: boolean;
}

export interface ComponentTestPerformanceObserverOptions {
  readonly maxSamples?: number;
  readonly nowMicros?: () => number;
  readonly onSample?: (sample: ComponentTestPerformanceSample) => void;
}

/** Public observer state contains only bounded, non-content metadata. */
export interface ComponentTestPerformanceObserver {
  readonly snapshot: () => ComponentTestPerformanceSnapshot;
  readonly reset: () => void;
  readonly dispose: () => void;
}

export interface PerformanceInputMetadata {
  readonly kind: ComponentTestPerformanceInputKind;
  readonly handled: boolean;
}

export interface PerformanceCommitMetadata {
  readonly frame: string | null;
  readonly frameCells: number;
  readonly changedCells: number;
  readonly writeCalls: number;
  readonly writeBytes: number;
  readonly fullFrame: boolean;
  readonly queue: number;
}

interface PerformanceRecorder {
  readonly recordInput: (input: PerformanceInputMetadata) => void;
  readonly recordCommit: (commit: PerformanceCommitMetadata) => void;
}

const RECORDERS = new WeakMap<ComponentTestPerformanceObserver, PerformanceRecorder>();

export function recordComponentTestPerformanceInput(
  observer: ComponentTestPerformanceObserver,
  input: PerformanceInputMetadata,
): void {
  RECORDERS.get(observer)?.recordInput(input);
}

export function recordComponentTestPerformanceCommit(
  observer: ComponentTestPerformanceObserver,
  commit: PerformanceCommitMetadata,
): void {
  RECORDERS.get(observer)?.recordCommit(commit);
}

interface PendingInput {
  readonly kind: ComponentTestPerformanceInputKind;
  readonly handled: boolean;
  readonly startedMicros: number;
}

interface MutableSnapshot {
  commits: number;
  writeCalls: number;
  writeBytes: number;
  fullClears: number;
  changedCells: number;
  queuePeak: number;
  resetCount: number;
}

export function createComponentTestPerformanceObserver(
  options: ComponentTestPerformanceObserverOptions = {},
): ComponentTestPerformanceObserver {
  const maxSamples = checkedMaxSamples(options.maxSamples);
  const nowMicros = options.nowMicros ?? monotonicMicros;
  if (typeof nowMicros !== "function") throw new TypeError("nowMicros must be a function");
  if (options.onSample !== undefined && typeof options.onSample !== "function") {
    throw new TypeError("onSample must be a function");
  }

  const pending: PendingInput[] = [];
  const samples: ComponentTestPerformanceSample[] = [];
  const totals: MutableSnapshot = {
    changedCells: 0,
    commits: 0,
    fullClears: 0,
    queuePeak: 0,
    resetCount: 0,
    writeBytes: 0,
    writeCalls: 0,
  };
  let hasCommit = false;
  let disposed = false;

  const recordInput = (input: PerformanceInputMetadata): void => {
    if (disposed) return;
    const startedMicros = checkedMicros(nowMicros());
    pending.length = 0;
    pending.push({ ...input, startedMicros });
  };

  const recordCommit = (commit: PerformanceCommitMetadata): void => {
    if (disposed) return;
    totals.commits += 1;
    totals.writeCalls += checkedCount(commit.writeCalls, "writeCalls");
    totals.writeBytes += checkedCount(commit.writeBytes, "writeBytes");
    totals.queuePeak = Math.max(totals.queuePeak, checkedCount(commit.queue, "queue"));
    totals.fullClears += commit.fullFrame || !hasCommit ? 1 : 0;
    totals.changedCells += hasCommit
      ? checkedCount(commit.changedCells, "changedCells")
      : commit.frameCells;
    hasCommit = true;

    if (pending.length === 0) return;
    const finishedMicros = checkedMicros(nowMicros());
    while (pending.length > 0) {
      const input = pending.shift();
      if (input === undefined) break;
      const sample = Object.freeze({
        frame: commit.frame,
        handled: input.handled,
        kind: input.kind,
        latencyMicros: Math.max(0, finishedMicros - input.startedMicros),
      });
      if (samples.length >= maxSamples) samples.shift();
      samples.push(sample);
      options.onSample?.(sample);
    }
  };

  const snapshot = (): ComponentTestPerformanceSnapshot =>
    Object.freeze({
      bytes: totals.writeBytes,
      changedCells: totals.changedCells,
      commits: totals.commits,
      disposed,
      fullClears: totals.fullClears,
      inputToFrame: Object.freeze([...samples]),
      inputToFrameMicros: Object.freeze(samples.map((sample) => sample.latencyMicros)),
      queuePeak: totals.queuePeak,
      resetCount: totals.resetCount,
      writeBytes: totals.writeBytes,
      writeCalls: totals.writeCalls,
    });

  const reset = (): void => {
    if (disposed) return;
    pending.length = 0;
    samples.length = 0;
    hasCommit = false;
    totals.changedCells = 0;
    totals.commits = 0;
    totals.fullClears = 0;
    totals.queuePeak = 0;
    totals.writeBytes = 0;
    totals.writeCalls = 0;
    totals.resetCount += 1;
  };

  const dispose = (): void => {
    if (disposed) return;
    disposed = true;
    pending.length = 0;
  };

  const observer = Object.freeze({ dispose, reset, snapshot });
  RECORDERS.set(observer, { recordCommit, recordInput });
  return observer;
}

function checkedMaxSamples(value: number | undefined): number {
  const maxSamples = value ?? MAX_COMPONENT_TEST_PERFORMANCE_SAMPLES;
  if (
    !Number.isSafeInteger(maxSamples) ||
    maxSamples < 1 ||
    maxSamples > MAX_COMPONENT_TEST_PERFORMANCE_SAMPLES
  ) {
    throw new RangeError(
      `maxSamples must be an integer from 1 through ${MAX_COMPONENT_TEST_PERFORMANCE_SAMPLES}`,
    );
  }
  return maxSamples;
}

function checkedMicros(value: number): number {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new RangeError("performance observer clock must return a non-negative safe integer");
  }
  return value;
}

function checkedCount(value: number, name: string): number {
  if (!Number.isSafeInteger(value) || value < 0) throw new RangeError(`${name} must be bounded`);
  return value;
}

function monotonicMicros(): number {
  return Math.max(0, Math.round(performance.now() * 1_000));
}
