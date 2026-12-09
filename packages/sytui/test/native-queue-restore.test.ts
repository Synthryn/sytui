/* oxlint-disable typescript/no-unsafe-type-assertion -- partial reconciler and queue stubs stand in for native-backed state */
import { describe, expect, it, vi } from "vitest";
import { NativeMutationTransactionAllocator } from "../src/host/index.ts";
import { lazyCommit } from "../src/react/direct/commit.ts";
import { createDirectInteractionGraph } from "../src/direct-interaction-graph.ts";
import { DirectFramePublisher } from "../src/direct-frame-publisher.ts";
import type { NativeFacadePendingCommit } from "../src/native-facade-commit.ts";
import {
  createNativeFacadeReconciler,
  type NativeFacadeReconcilerOptions,
} from "../src/native-facade-reconciler.ts";
import { handleNativeFacadeCommitFailure } from "../src/native-facade-recovery.ts";
import {
  abortNativeFacadeRootCommit,
  cleanupNativeFacadePublicationContext,
  type NativeFacadeRootAbortOptions,
} from "../src/native-facade-root-abort.ts";
import { discardPendingNativeCommit } from "../src/native-facade-root-support.ts";
import type { SytuiRenderOutput } from "../src/facade-types.ts";
import type { DirectFramePayload } from "../src/host-source.ts";
import { renderContext as context } from "./native-facade-fixtures.ts";

vi.mock("../src/native-facade-context.ts", () => ({
  nativeCommitContext: () => ({
    sessionGeneration: "1",
    sceneRevision: "1",
    rootEpoch: "7",
    columns: 80,
    rows: 24,
    frame: "1",
  }),
}));
vi.mock("../src/direct-style-states.ts", () => ({
  DirectContextCache: class {
    bindings = () => [];
    styleStates = () => [];
  },
}));
const handle = { session: 1n, node: 9n, generation: 1n };

function entry(
  rootEpoch: string,
  restore?: () => void,
  overlay = false,
): NativeFacadePendingCommit {
  return {
    context: { rootEpoch },
    ...(restore === undefined ? {} : { direct: { restore } }),
    ...(overlay ? { nativeOverlayFollowup: () => null } : {}),
  } as unknown as NativeFacadePendingCommit;
}

function direct(output: SytuiRenderOutput): DirectFramePayload {
  return output.direct as DirectFramePayload;
}

describe("discarding never-admitted queued commits", () => {
  it("restores once, only for the discarded epoch's entry that carries a direct frame", () => {
    const restored = vi.fn<() => void>();
    const other = vi.fn<() => void>();
    const withDirect = entry("7", restored);
    const queue = [entry("7"), withDirect, entry("8", other)];
    discardPendingNativeCommit(queue, 7n);
    expect(restored).toHaveBeenCalledOnce();
    expect(other).not.toHaveBeenCalled();
    expect(queue).toHaveLength(1);
    expect(queue[0]?.context.rootEpoch).toBe("8");
  });
});

describe("forcing a full native frame", () => {
  it("restores the direct frame of a queued overlay follow-up and keeps other entries", () => {
    const restored = vi.fn<() => void>();
    const kept = vi.fn<() => void>();
    const queue = [entry("7", restored, true), entry("7", kept)];
    const reconciler = createNativeFacadeReconciler({
      pendingCommitQueue: queue,
      setNativeRootEpoch: vi.fn<(epoch: bigint) => void>(),
    } as unknown as NativeFacadeReconcilerOptions<unknown>);
    reconciler.forceNativeFullFrame();
    expect(restored).toHaveBeenCalledOnce();
    expect(kept).not.toHaveBeenCalled();
    expect(queue).toHaveLength(1);
  });
});

describe("a later empty commit of an already admitted direct frame", () => {
  it("carries no direct frame, so discarding it never gives back admitted mutations", () => {
    const transactionAllocator = new NativeMutationTransactionAllocator();
    const publisher = new DirectFramePublisher({
      graph: createDirectInteractionGraph({}),
      sessionGeneration: 1n,
      transactionAllocator,
      onCommitted: undefined,
      requestFrame: vi.fn<() => void>(),
    });
    publisher.stage(
      lazyCommit(
        [
          { kind: "set-text", handle, text: "once" },
          { kind: "commit", transaction: transactionAllocator.allocate() },
        ],
        1n,
        new Map(),
        null,
      ),
    );
    const frame = direct(publisher.publish(context));
    const restore = vi.spyOn(frame, "restore");
    const queue: NativeFacadePendingCommit[] = [];
    const reconciler = createNativeFacadeReconciler({
      pendingCommitQueue: queue,
      preparedRootCommit: () => null,
      committedRootCommit: () => ({
        epoch: 7n,
        direct: frame,
        artifacts: { accessibility: { focusedNodeId: null }, targets: [] },
        viewport: { columns: 80, rows: 24 },
      }),
      committedViewport: { columns: 80, rows: 24 },
      committedViewportEpoch: () => 1n,
      rootEpoch: () => 7n,
      nativeRootEpoch: () => -1n,
      nativeViewportEpoch: () => -1n,
      setNativeViewportEpoch: vi.fn<(epoch: bigint) => void>(),
      setNativeRootEpoch: vi.fn<(epoch: bigint) => void>(),
      interaction: undefined,
      source: {
        direct: {
          emptyCommit: () => new Uint8Array([1]),
          events: {
            takeScroll: () => undefined,
            scrollMoved: () => false,
            pointerHeld: () => false,
            pointerFocus: () => null,
          },
          overlays: () => [],
          styleNodes: () => ({}),
          styleEvidence: () => ({}),
          generationOf: () => 1n,
          defaultFocusTarget: () => null,
        },
      },
    } as unknown as NativeFacadeReconcilerOptions<unknown>);
    void reconciler.reconcile(undefined as never, undefined as never);
    void reconciler.reconcile(undefined as never, undefined as never);
    expect(queue).toHaveLength(2);
    expect(queue[0]?.direct).toBe(frame);
    expect(queue[1]?.direct).toBeUndefined();
    queue.shift(); // native admitted the first frame
    discardPendingNativeCommit(queue, 7n);
    expect(restore).not.toHaveBeenCalled();
  });
});

describe("other paths that drop never-admitted queued frames", () => {
  it("restores every entry of an aborted root, and only that root's", () => {
    const mine = [vi.fn<() => void>(), vi.fn<() => void>()];
    const other = vi.fn<() => void>();
    const queue = [entry("7", mine[0]), entry("8", other), entry("7", mine[1])];
    abortNativeFacadeRootCommit(
      { epoch: 7n } as never,
      {
        abortedRootEpochs: new Set(),
        discardOverlayFollowups: vi.fn<() => void>(),
        output: { removeRootEpoch: vi.fn<() => void>() },
        onNativeRootAborted: undefined,
        pendingCommitQueue: queue,
        pendingPublications: [],
        pendingCommits: new Map(),
        nativeRecoveryTransactions: new Set(),
        getLastNativeCommit: () => null,
        setLastNativeCommit: vi.fn<() => void>(),
        setNativeRootEpoch: vi.fn<() => void>(),
        setNativeViewportEpoch: vi.fn<() => void>(),
        getPreparedRootCommit: () => null,
        setPreparedRootCommit: vi.fn<() => void>(),
        getPendingRootCommit: () => null,
        setPendingRootCommit: vi.fn<() => void>(),
        getRootEpoch: () => 0n,
        setRootEpoch: vi.fn<() => void>(),
        getCommittedRootCommit: () => null,
        hasOrchestrator: () => false,
        notifySourceCommit: vi.fn<() => void>(),
        requestBackgroundDrain: vi.fn<() => void>(),
      } as unknown as NativeFacadeRootAbortOptions,
    );
    expect(mine[0]).toHaveBeenCalledOnce();
    expect(mine[1]).toHaveBeenCalledOnce();
    expect(other).not.toHaveBeenCalled();
    expect(queue).toHaveLength(1);
  });

  it("restores the queued frames of a publication context being cleaned up", () => {
    const restores = [vi.fn<() => void>(), vi.fn<() => void>()];
    const failed = entry("7");
    const queue = [entry("7", restores[0]), entry("7", restores[1])];
    cleanupNativeFacadePublicationContext(
      {
        pendingCommits: new Map([["1", failed]]),
        nativeRecoveryTransactions: new Set(),
        pendingCommitQueue: queue,
        pendingPublications: [],
      },
      "1",
      failed,
      (first, second) => first.rootEpoch === second.rootEpoch,
      true,
    );
    expect(restores[0]).toHaveBeenCalledOnce();
    expect(restores[1]).toHaveBeenCalledOnce();
    expect(queue).toHaveLength(0);
  });

  it.each([
    ["a recovery-required failure", true],
    ["a failed full-frame commit", false],
  ])("restores every queued frame after %s", (_name, recoveryRequired) => {
    const restores = [vi.fn<() => void>(), vi.fn<() => void>()];
    const queue = [entry("7", restores[0]), entry("7", restores[1])];
    const failed = { context: { rootEpoch: "7", fullFrame: true } } as NativeFacadePendingCommit;
    handleNativeFacadeCommitFailure({
      transaction: "1",
      recoveryRequired,
      error: new Error("output failed"),
      pendingCommits: new Map([["1", failed]]),
      pendingCommitQueue: queue,
      pendingPublications: [],
      recoveryTransactions: new Set(),
      onRecoverableError: vi.fn<() => void>(),
    });
    expect(restores[0]).toHaveBeenCalledOnce();
    expect(restores[1]).toHaveBeenCalledOnce();
    expect(queue).toHaveLength(0);
  });
});
