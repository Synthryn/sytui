import { performance } from "node:perf_hooks";
import type { InputInteractionReceipt, NativeFrameSnapshot } from "@sytui/host-node";
import type { NativeComponentCommit } from "./component-renderer-native.ts";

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
  /** Alias for writeBytes, matching benchmark byte counters. */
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
  /** Retained input-to-frame samples; defaults to the bounded maximum. */
  readonly maxSamples?: number;
  /** Monotonic microseconds used for input-to-frame measurements. */
  readonly nowMicros?: () => number;
  /** Called only for retained input-to-frame samples. */
  readonly onSample?: (sample: ComponentTestPerformanceSample) => void;
}

/** Commit evidence consumed by the public testing observer. */
export interface ComponentTestPerformanceCommit {
  readonly frame: string | null;
  readonly nativeFrame: NativeFrameSnapshot | null;
  readonly writeCalls: number;
  readonly writeBytes: number;
  readonly fullFrame: boolean;
  readonly queue: number;
}

export function performanceCommitFromNative(
  commit: NativeComponentCommit,
): ComponentTestPerformanceCommit {
  return {
    frame: commit.applied.frame ?? commit.applied.nativeFrame?.frameHash ?? null,
    fullFrame: commit.fullFrame === true,
    nativeFrame: commit.applied.nativeFrame ?? null,
    queue: commit.acknowledgement.queued,
    writeBytes: commit.output.byteLength,
    writeCalls: commit.outputWriteCalls ?? 0,
  };
}

export interface ComponentTestPerformanceObserver {
  readonly snapshot: () => ComponentTestPerformanceSnapshot;
  readonly reset: () => void;
  readonly dispose: () => void;
  /** Internal renderer hook; public only so the observer remains structurally typed. */
  readonly recordInput: (receipt: InputInteractionReceipt) => void;
  /** Internal renderer hook; public only so the observer remains structurally typed. */
  readonly recordCommit: (commit: ComponentTestPerformanceCommit) => void;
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
  let previousFrame: NativeFrameSnapshot | null = null;
  let disposed = false;

  const recordInput = (receipt: InputInteractionReceipt): void => {
    if (disposed) return;
    const startedMicros = checkedMicros(nowMicros());
    pending.length = 0;
    if (pending.length >= maxSamples) pending.shift();
    pending.push({
      handled: receipt.handled,
      kind: inputKind(receipt),
      startedMicros,
    });
  };

  const recordCommit = (commit: ComponentTestPerformanceCommit): void => {
    if (disposed) return;
    const nativeFrame = commit.nativeFrame;
    totals.commits += 1;
    totals.writeCalls += checkedCount(commit.writeCalls, "writeCalls");
    totals.writeBytes += checkedCount(commit.writeBytes, "writeBytes");
    totals.queuePeak = Math.max(totals.queuePeak, checkedCount(commit.queue, "queue"));
    totals.fullClears += commit.fullFrame || previousFrame === null ? 1 : 0;
    totals.changedCells += changedCells(previousFrame, nativeFrame);
    previousFrame = nativeFrame;

    if (pending.length === 0) return;
    const finishedMicros = checkedMicros(nowMicros());
    const frame = commit.frame;
    while (pending.length > 0) {
      const input = pending.shift();
      if (input === undefined) break;
      const sample = Object.freeze({
        frame,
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
    previousFrame = null;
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
    previousFrame = null;
  };

  return Object.freeze({ dispose, recordCommit, recordInput, reset, snapshot });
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

function inputKind(receipt: InputInteractionReceipt): ComponentTestPerformanceInputKind {
  switch (receipt.event.type) {
    case "key":
      return "keyboard";
    case "mouse":
      return "pointer";
    case "text":
      return "text";
    case "paste":
      return "paste";
    case "resize":
      return "resize";
    case "control":
    case "eof":
    case "error":
    case "focus":
    case "reply":
    case "signal":
      return "other";
  }
}

function changedCells(
  previous: NativeFrameSnapshot | null,
  current: NativeFrameSnapshot | null,
): number {
  if (current === null) return 0;
  if (previous === null) return current.cells.length;
  if (previous.frameHash === current.frameHash) return 0;
  const previousSpans = spanTexts(previous);
  const currentSpans = spanTexts(current);
  const maximum = Math.max(previous.cells.length, current.cells.length);
  let changed = 0;
  for (let index = 0; index < maximum; index += 1) {
    const before = cellFingerprint(previous.cells[index], previousSpans);
    const after = cellFingerprint(current.cells[index], currentSpans);
    if (before !== after) changed += 1;
  }
  return changed;
}

function spanTexts(frame: NativeFrameSnapshot): ReadonlyMap<string, string> {
  const spans = new Map<string, string>();
  for (const span of frame.spans) spans.set(span.id, span.text);
  return spans;
}

function cellFingerprint(
  cell: NativeFrameSnapshot["cells"][number] | undefined,
  spans: ReadonlyMap<string, string>,
): string {
  if (cell === undefined) return "missing";
  return `${cell.kind}:${cell.spanId ?? ""}:${cell.headOffset ?? ""}:${cell.styleId}:${cell.spanId === null ? "" : (spans.get(cell.spanId) ?? "")}`;
}
