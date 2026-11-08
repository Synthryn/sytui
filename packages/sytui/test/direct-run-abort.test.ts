import { NativeMutationTransactionAllocator } from "@sytui/host-node";
import {
  SLICE_PROTOCOL_REVISION,
  decodeSliceMutationCommit,
  encodeSliceMutationCommit,
} from "@sytui/jsx";
import type { DirectCommit } from "@sytui/react";
import { describe, expect, it, vi } from "vitest";
import { createDirectInteractionGraph } from "../src/direct-interaction-graph.ts";
import { DirectFramePublisher } from "../src/direct-frame-publisher.ts";
import type { SytuiRenderOutput } from "../src/facade-types.ts";
import { renderContext as context } from "./native-facade-fixtures.ts";

const handle = { session: 1n, node: 9n, generation: 1n };

function setup() {
  const transactionAllocator = new NativeMutationTransactionAllocator();
  const requestFrame = vi.fn<() => void>();
  const publisher = new DirectFramePublisher({
    graph: createDirectInteractionGraph({}),
    sessionGeneration: 1n,
    transactionAllocator,
    onCommitted: undefined,
    requestFrame,
  });
  const commit = (text: string): DirectCommit => ({
    encoded: encodeSliceMutationCommit({
      revision: SLICE_PROTOCOL_REVISION,
      operations: [
        { kind: "set-text", handle, text },
        { kind: "commit", transaction: transactionAllocator.allocate() },
      ],
    }),
    revision: 1n,
    handles: new Map(),
    interaction: null,
    bridgeArtifacts: new Map(),
  });
  return { publisher, commit, requestFrame };
}

function texts(output: SytuiRenderOutput): unknown[] {
  if (output.direct === undefined) throw new Error("direct payload missing");
  return decodeSliceMutationCommit(output.direct.encoded).operations.flatMap((op) =>
    op.kind === "set-text" ? [op.text] : [],
  );
}

function markSubmitted(output: SytuiRenderOutput): void {
  if (output.direct === undefined) throw new Error("direct payload missing");
  output.direct.submitted = true;
}

describe("direct frame publisher", () => {
  it("re-sends the mutations of a frame aborted before the native session saw them", () => {
    const { publisher, commit, requestFrame } = setup();
    publisher.stage(commit("one"));
    const aborted = publisher.publish(context);
    aborted.onAbort?.();
    expect(requestFrame).toHaveBeenCalledOnce();
    publisher.stage(commit("two"));
    const next = publisher.publish(context);
    expect(texts(next)).toEqual(["one", "two"]);
    // Aborting a frame that carried the lost mutations keeps them lost-and-found.
    next.onAbort?.();
    const again = publisher.publish(context);
    expect(texts(again)).toEqual(["one", "two"]);
  });

  it("sends an empty commit when nothing changed and does not replay a submitted frame", () => {
    const { publisher, commit, requestFrame } = setup();
    publisher.stage(commit("one"));
    const sent = publisher.publish(context);
    markSubmitted(sent);
    sent.onAbort?.();
    expect(requestFrame).not.toHaveBeenCalled();
    const quiet = publisher.publish(context);
    expect(texts(quiet)).toEqual([]);
    expect(quiet.artifacts).toMatchObject({ unchanged: true });
  });
});
