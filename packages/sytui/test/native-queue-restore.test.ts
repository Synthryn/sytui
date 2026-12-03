import { describe, expect, it, vi } from "vitest";
import { NativeMutationTransactionAllocator } from "../src/host/index.ts";
import { decodeSliceMutationCommit } from "../src/jsx/index.ts";
import { lazyCommit } from "../src/react/direct/commit.ts";
import { createDirectInteractionGraph } from "../src/direct-interaction-graph.ts";
import { DirectFramePublisher } from "../src/direct-frame-publisher.ts";
import type { NativeFacadePendingCommit } from "../src/native-facade-commit.ts";
import {
  createNativeFacadeReconciler,
  type NativeFacadeReconcilerOptions,
} from "../src/native-facade-reconciler.ts";
import { discardPendingNativeCommit } from "../src/native-facade-root-support.ts";
import type { SytuiRenderOutput } from "../src/facade-types.ts";
import type { DirectFramePayload } from "../src/host-source.ts";
import { renderContext as context } from "./native-facade-fixtures.ts";

const handle = { session: 1n, node: 9n, generation: 1n };

function entry(rootEpoch: string, restore?: () => void, overlay = false): NativeFacadePendingCommit {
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

describe("a refused frame after an admitted one", () => {
  it("does not give back what native already admitted", () => {
    const transactionAllocator = new NativeMutationTransactionAllocator();
    const requestFrame = vi.fn<() => void>();
    const publisher = new DirectFramePublisher({
      graph: createDirectInteractionGraph({}),
      sessionGeneration: 1n,
      transactionAllocator,
      onCommitted: undefined,
      requestFrame,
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
    const admitted = direct(publisher.publish(context));
    admitted.submitted = true;
    const refused = direct(publisher.publish(context));
    refused.submitted = true;
    refused.restore();
    expect(requestFrame).not.toHaveBeenCalled();
    const kinds = decodeSliceMutationCommit(direct(publisher.publish(context)).encoded).operations.map(
      (op) => op.kind,
    );
    expect(kinds).toEqual(["commit"]);
  });
});
