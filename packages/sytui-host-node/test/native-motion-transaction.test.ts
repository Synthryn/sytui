import { describe, expect, it, vi } from "vitest";
import {
  decodeSliceMutationBatch,
  HostIdentityReconciler,
  type NativeMotionCancelIntent,
} from "../../sytui-jsx/src/index.ts";

import {
  createNativeMotionFrameTransaction,
  NativeMutationTransactionAllocator,
  stageNativeMotionIntents,
  type NativeMotionFrame,
  type NativeMotionIntentResult,
  type NativeMotionSessionAdapter,
} from "../src/index.ts";

const HANDLE = Object.freeze({ session: 1n, node: 1n, generation: 1n });

function property(id: number, name: string, valueKind: string) {
  return Object.freeze({
    id,
    name,
    mode: "interpolated",
    valueKind,
    invalidation: "paint",
  });
}

function requiredHandle(result: ReturnType<HostIdentityReconciler["reconcile"]>) {
  const handle = result.handles.get("root");
  if (handle === undefined) throw new Error("root handle is missing");
  return handle;
}

function frame(sequence: string, values: NativeMotionFrame["values"]): NativeMotionFrame {
  return Object.freeze({
    identity: "1",
    generation: "1",
    sequence,
    timeMicros: String(Number(sequence) * 16_000),
    phase: "active",
    progress: 5_000,
    easedProgress: 5_000,
    finalFrame: false,
    values,
  });
}

function adapter() {
  const commits: Array<Readonly<{ transaction: string; accepted: boolean }>> = [];
  const cancels: string[] = [];
  const value: NativeMotionSessionAdapter = {
    start: () => null,
    poll: () => [],
    nextWake: () => null,
    pending: () => 0,
    commit: (_frame, transaction, accepted) => {
      commits.push({ transaction, accepted });
      return {
        accepted,
        active: accepted,
        cancelled: !accepted,
        transaction,
        nextWakeMicros: accepted ? "32000" : null,
      };
    },
    cancel: (identity, generation) => {
      cancels.push(`${identity}:${generation}`);
      return true;
    },
  };
  return { value, commits, cancels };
}

describe("native motion transactions", () => {
  it("shares one monotonic allocator across interleaved JSX and Rust frames", () => {
    const allocator = new NativeMutationTransactionAllocator();
    const reconciler = new HostIdentityReconciler({ transactionAllocator: allocator });
    const normal = reconciler.reconcile({
      kind: "view",
      key: null,
      props: {},
      children: [],
    });
    const native = adapter();
    const motion = createNativeMotionFrameTransaction({
      allocator,
      adapter: native.value,
      frame: frame("1", [
        {
          property: property(140, "opacity", "fixed-point"),
          kind: "fixed-point",
          raw: "500",
          scale: 3,
        },
        {
          property: property(138, "background-color", "color"),
          kind: "color",
          color: { red: 12, green: 34, blue: 171, alpha: 128 },
        },
      ]),
      handle: requiredHandle(normal),
      revision: normal.batch.revision,
    });
    const next = reconciler.reconcile({
      kind: "view",
      key: null,
      props: { id: "next" },
      children: [],
    });

    expect(normal.batch.operations.at(-1)).toEqual({ kind: "commit", transaction: 1n });
    expect(motion.transaction).toBe("2");
    expect(next.batch.operations.at(-1)).toEqual({ kind: "commit", transaction: 3n });
    expect(decodeSliceMutationBatch(motion.encoded).operations).toEqual([
      {
        kind: "set-style",
        handle: HANDLE,
        name: "opacity",
        value: { kind: "integer", value: 128n },
      },
      {
        kind: "set-style",
        handle: HANDLE,
        name: "background",
        value: { kind: "text", value: "#0c22ab80" },
      },
      { kind: "commit", transaction: 2n },
    ]);
    expect(native.commits).toEqual([]);
    expect(motion.accepted()).toMatchObject({ kind: "accepted", transaction: "2" });
    expect(native.commits).toEqual([{ transaction: "2", accepted: true }]);
    expect(motion.rejected()).toBe(motion.accepted());
    expect(native.commits).toHaveLength(1);
  });

  it("settles rejection and cancellation through explicit native hooks", () => {
    const allocator = new NativeMutationTransactionAllocator();
    const native = adapter();
    const first = createNativeMotionFrameTransaction({
      allocator,
      adapter: native.value,
      frame: frame("1", [
        {
          property: property(140, "opacity", "fixed-point"),
          kind: "fixed-point",
          raw: "0",
          scale: 3,
        },
      ]),
      handle: HANDLE,
      revision: { major: 0, minor: 4 },
    });
    const second = createNativeMotionFrameTransaction({
      allocator,
      adapter: native.value,
      frame: frame("2", [
        {
          property: property(140, "opacity", "fixed-point"),
          kind: "fixed-point",
          raw: "1000",
          scale: 3,
        },
      ]),
      handle: HANDLE,
      revision: { major: 0, minor: 4 },
    });

    expect(first.rejected()).toMatchObject({ kind: "rejected", transaction: "1" });
    expect(second.cancel()).toEqual({ kind: "cancelled", transaction: "2", cancelled: true });
    expect(native.commits).toEqual([{ transaction: "1", accepted: false }]);
    expect(native.cancels).toEqual(["1:1"]);
  });

  it("keeps staged intents inert until the normal commit is accepted", () => {
    const allocator = new NativeMutationTransactionAllocator();
    const reconciled = new HostIdentityReconciler({ transactionAllocator: allocator }).reconcile({
      kind: "view",
      key: null,
      props: {},
      children: [],
    });
    const intent: NativeMotionCancelIntent = {
      kind: "cancel",
      identity: "root",
      handle: HANDLE,
    };
    const accepted = vi.fn<(result: NativeMotionIntentResult) => void>();
    const rejected = vi.fn<(result: NativeMotionIntentResult) => void>();
    const cancelled = vi.fn<(result: NativeMotionIntentResult) => void>();
    const staged = stageNativeMotionIntents(
      { ...reconciled, motionIntents: Object.freeze([intent]) },
      { accepted, rejected, cancelled },
    );

    expect(accepted).not.toHaveBeenCalled();
    expect(rejected).not.toHaveBeenCalled();
    expect(cancelled).not.toHaveBeenCalled();
    expect(staged.accepted()).toMatchObject({ kind: "accepted", transaction: "1" });
    expect(accepted).toHaveBeenCalledOnce();
    expect(staged.rejected()).toBe(staged.accepted());
    expect(rejected).not.toHaveBeenCalled();
  });
});
