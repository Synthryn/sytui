/* oxlint-disable typescript/no-unsafe-type-assertion -- partial reconciler and queue stubs stand in for native-backed state */
import { describe, expect, it, vi } from "vitest";
import {
  NativeMutationTransactionAllocator,
  type InputInteractionHost,
  type NativeScrollInput,
} from "../src/host/index.ts";
import { lazyCommit } from "../src/react/direct/commit.ts";
import { createDirectScroll } from "../src/direct-scroll.ts";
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
import type { DirectInputHooks } from "../src/direct-event-types.ts";
import type { DirectFramePayload } from "../src/host-source.ts";
import { renderContext as context } from "./native-facade-fixtures.ts";

vi.mock("../src/native-facade-context.ts", () => ({
  nativeCommitContext: ({ revealFocus, scroll }: { revealFocus: boolean; scroll: unknown }) => ({
    revealFocus,
    scroll,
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

function entry(rootEpoch: string, restore?: () => void): NativeFacadePendingCommit {
  return {
    context: { rootEpoch },
    ...(restore === undefined ? {} : { restore }),
  } as unknown as NativeFacadePendingCommit;
}

function direct(output: SytuiRenderOutput): DirectFramePayload {
  return output.direct as DirectFramePayload;
}

describe("discarding never-admitted queued commits", () => {
  it("restores once, only for the discarded epoch's entry that owes something", () => {
    const restored = vi.fn<() => void>();
    const other = vi.fn<() => void>();
    const owing = entry("7", restored);
    const queue = [entry("7"), owing, entry("8", other)];
    discardPendingNativeCommit(queue, 7n);
    expect(restored).toHaveBeenCalledOnce();
    expect(other).not.toHaveBeenCalled();
    expect(queue).toHaveLength(1);
    expect(queue[0]?.context.rootEpoch).toBe("8");
  });
});

const noScroll: Pick<DirectInputHooks, "takeScroll" | "returnScroll"> = {
  takeScroll: () => undefined,
  returnScroll: () => undefined,
};

/** A published frame and the reconciler that submits it, over a queue the native side never takes from. */
function submitting(
  scroll: typeof noScroll = noScroll,
  interaction?: Pick<InputInteractionHost, "takeFocusReveal" | "returnFocusReveal" | "snapshot">,
) {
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
  const queue: NativeFacadePendingCommit[] = [];
  const requestReconcile = vi.fn<(source: string) => void>();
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
    requestReconcile,
    interaction,
    source: {
      direct: {
        emptyCommit: () => new Uint8Array([1]),
        events: {
          ...scroll,
          pressKeepsText: () => false,
          selectableBoxes: () => [],
          selectionStarted: () => undefined,
          pointerHeld: () => false,
          pointerFocus: () => null,
          focusStaysPut: () => false,
        },
        overlays: () => ({ roots: [], handles: new Map(), formerIds: new Set() }),
        styleNodes: () => ({}),
        styleEvidence: () => ({}),
        generationOf: () => 1n,
        defaultFocusTarget: () => null,
      },
    },
  } as unknown as NativeFacadeReconcilerOptions<unknown>);
  const submit = (): NativeFacadePendingCommit | undefined => {
    void reconciler.reconcile(undefined as never, undefined as never);
    return queue.at(-1);
  };
  return { frame, queue, reconciler, requestReconcile, submit };
}

describe("a later empty commit of an already admitted direct frame", () => {
  it("never gives back admitted mutations when it is discarded", () => {
    const { frame, queue, submit } = submitting();
    const restore = vi.spyOn(frame, "restore");
    submit();
    submit();
    expect(queue).toHaveLength(2);
    queue.shift(); // native admitted the first frame
    discardPendingNativeCommit(queue, 7n);
    expect(queue).toHaveLength(0);
    expect(restore).not.toHaveBeenCalled();
  });
});

describe("a queued frame dropped before native admitted it", () => {
  it("leaves its full repaint to the next frame, once, and asks for no frame of its own", () => {
    const { queue, reconciler, requestReconcile, submit } = submitting();
    reconciler.forceNativeFullFrame();
    expect(submit()?.context.fullFrame).toBe(true);
    requestReconcile.mockClear();

    discardPendingNativeCommit(queue, 7n);

    expect(requestReconcile).not.toHaveBeenCalled();
    expect(submit()?.context.fullFrame).toBe(true);
    expect(submit()?.context.fullFrame).toBeUndefined();
  });

  it("hands back scrolls of several frames in the order they were made, ahead of later ones", () => {
    const graph = { topModal: (): undefined => undefined };
    const scroll = createDirectScroll({ graph });
    const { queue, submit } = submitting({
      takeScroll: () => scroll.take(),
      returnScroll: (returned) => scroll.giveBack(returned),
    });
    for (const rows of [1, 2]) {
      scroll.wheel(9n, rows, rows);
      submit();
    }
    scroll.wheel(9n, 3, 3);

    discardPendingNativeCommit(queue, 7n);

    expect(scroll.take()?.commands.map((command) => command.amount)).toEqual([1, 2, 3]);
  });

  it("hands back the scroll and the focus it was to bring into view", () => {
    const scroll = { commands: [{ kind: "page", node: "9", amount: 1, atMillis: 1 }] } as const;
    const returnScroll = vi.fn<(scroll: NativeScrollInput) => void>();
    const returnFocusReveal = vi.fn<() => void>();
    const { queue, submit } = submitting(
      { takeScroll: () => scroll, returnScroll },
      {
        snapshot: { focusedNodeId: 9n } as InputInteractionHost["snapshot"],
        takeFocusReveal: () => true,
        returnFocusReveal,
      },
    );
    submit();
    discardPendingNativeCommit(queue, 7n);
    expect(returnScroll).toHaveBeenCalledExactlyOnceWith(scroll);
    expect(returnFocusReveal).toHaveBeenCalledOnce();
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
