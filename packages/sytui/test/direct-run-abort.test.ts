import { NativeMutationTransactionAllocator } from "../src/host/index.ts";
import { decodeSliceMutationCommit } from "../src/jsx/index.ts";
import { lazyCommit } from "../src/react/direct/commit.ts";
import type { DirectCommit } from "../src/react/index.ts";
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
    overlays: () => ({ roots: [], handles: new Map(), formerIds: new Set() }),
    requestFrame,
  });
  let node = handle.node;
  const commit = (text: string): DirectCommit =>
    lazyCommit(
      [
        { kind: "set-text", handle: { ...handle, node: node++ }, text },
        { kind: "commit", transaction: transactionAllocator.allocate() },
      ],
      1n,
      new Map(),
      null,
    );
  return { publisher, commit, requestFrame };
}

function texts(output: SytuiRenderOutput): unknown[] {
  if (output.direct === undefined) throw new Error("direct payload missing");
  return decodeSliceMutationCommit(output.direct.encoded).operations.flatMap((op) =>
    op.kind === "set-text" ? [op.text] : [],
  );
}

function operationKinds(output: SytuiRenderOutput): string[] {
  if (output.direct === undefined) throw new Error("direct payload missing");
  return decodeSliceMutationCommit(output.direct.encoded).operations.map((op) => op.kind);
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
    // The aborted frame carried the recovered mutations, so they are still owed.
    next.onAbort?.();
    const again = publisher.publish(context);
    expect(texts(again)).toEqual(["one", "two"]);
  });

  it("re-sends a withdrawn frame of any size", () => {
    const { publisher, commit } = setup();
    const count = 150_000;
    const large = lazyCommit(
      [
        ...Array.from({ length: count }, (_, node) => ({
          kind: "set-text" as const,
          handle: { ...handle, node: BigInt(node + 100) },
          text: "x",
        })),
        ...commit("end").operations.slice(-1),
      ],
      1n,
      new Map(),
      null,
    );
    publisher.stage(large);
    publisher.publish(context).onAbort?.();
    publisher.stage(commit("two"));
    const next = publisher.publish(context);
    next.onAbort?.();
    expect(texts(publisher.publish(context))).toHaveLength(count + 1);
  });

  it("carries a restaged take and the staged one in one frame, in order", () => {
    const { publisher, commit } = setup();
    publisher.stage(commit("one"));
    publisher.restage(commit("two"));
    const frame = publisher.publish(context);
    expect(texts(frame)).toEqual(["one", "two"]);
    const kinds = operationKinds(frame);
    expect(kinds.filter((kind) => kind === "commit")).toHaveLength(1);
    expect(kinds.at(-1)).toBe("commit");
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
    expect(quiet.artifacts).toMatchObject({ unchanged: "1" });
  });
});

describe("direct frame publisher: a submission refused before native admitted it", () => {
  it("owes its mutations to the next frame", () => {
    const { publisher, commit, requestFrame } = setup();
    publisher.stage(commit("one"));
    const refused = publisher.publish(context);
    markSubmitted(refused);
    refused.direct?.restore();
    expect(requestFrame).toHaveBeenCalledOnce();
    publisher.stage(commit("two"));
    expect(texts(publisher.publish(context))).toEqual(["one", "two"]);
  });

  it("puts them ahead of a newer frame that was published but not yet sent", () => {
    // The newer frame is a delta over them (it may retire a program they register): order matters.
    const { publisher, commit } = setup();
    publisher.stage(commit("one"));
    const refused = publisher.publish(context);
    markSubmitted(refused);
    publisher.stage(commit("two"));
    const newer = publisher.publish(context);
    refused.direct?.restore();
    expect(texts(newer)).toEqual(["one", "two"]);
    expect(newer.direct?.changed).toBe(true);
    refused.direct?.restore();
    refused.onAbort?.();
    expect(texts(newer)).toEqual(["one", "two"]);
  });

  it("puts an aborted older frame ahead of a newer unsent one too", () => {
    const { publisher, commit } = setup();
    publisher.stage(commit("one"));
    const older = publisher.publish(context);
    publisher.stage(commit("two"));
    const newer = publisher.publish(context);
    older.onAbort?.();
    expect(texts(newer)).toEqual(["one", "two"]);
  });
});
