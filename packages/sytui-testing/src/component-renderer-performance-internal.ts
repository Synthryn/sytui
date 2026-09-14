import type { InputInteractionReceipt, NativeFrameSnapshot } from "@sytui/host-node";
import type { NativeComponentCommit } from "./component-renderer-native.ts";
import {
  recordComponentTestPerformanceCommit,
  recordComponentTestPerformanceInput,
  type ComponentTestPerformanceInputKind,
  type ComponentTestPerformanceObserver,
  type PerformanceCommitMetadata,
  type PerformanceInputMetadata,
} from "./component-renderer-performance.ts";

export function performanceInputFromReceipt(
  receipt: InputInteractionReceipt,
): PerformanceInputMetadata {
  return Object.freeze({ handled: receipt.handled, kind: inputKind(receipt) });
}

export function performanceCommitFromNative(
  commit: NativeComponentCommit,
  previousFrame: NativeFrameSnapshot | null,
): PerformanceCommitMetadata {
  const nativeFrame = commit.applied.nativeFrame ?? null;
  return Object.freeze({
    changedCells: changedCells(previousFrame, nativeFrame),
    frame: commit.applied.frame ?? nativeFrame?.frameHash ?? null,
    frameCells: nativeFrame?.cells.length ?? 0,
    fullFrame: commit.fullFrame === true,
    queue: commit.acknowledgement.queued,
    writeBytes: commit.output.byteLength,
    writeCalls: commit.outputWriteCalls ?? 0,
  });
}

export function recordPerformanceInput(
  observer: ComponentTestPerformanceObserver | undefined,
  receipt: InputInteractionReceipt,
): void {
  if (observer !== undefined) {
    recordComponentTestPerformanceInput(observer, performanceInputFromReceipt(receipt));
  }
}

export function recordPerformanceCommit(
  observer: ComponentTestPerformanceObserver | undefined,
  commit: NativeComponentCommit,
  previousFrame: NativeFrameSnapshot | null,
): NativeFrameSnapshot | null {
  if (observer === undefined) return previousFrame;
  recordComponentTestPerformanceCommit(
    observer,
    performanceCommitFromNative(commit, previousFrame),
  );
  return commit.applied.nativeFrame ?? null;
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
