import { describe, expect, it } from "vitest";

import { AgentStreamController } from "../src/controllers/index.ts";
import { createElement, type ReactNode } from "react";
import { createSourceScheduler } from "../src/index.ts";
import { createTestFrameSource } from "./support/host-source.ts";

function element(value: string): ReactNode {
  return createElement("text", null, value);
}

async function settle(): Promise<void> {
  await new Promise<void>((resolve) => queueMicrotask(resolve));
}

describe("source transaction scheduler", () => {
  it("publishes nested source changes as one explicit commit", () => {
    const source = createTestFrameSource({
      initialState: 0,
      render: (state) => element(String(state)),
    });
    const commits: bigint[] = [];
    source.scheduler.subscribe((commit) => commits.push(commit.revision));

    const outer = source.beginTransaction();
    source.setState(1);
    const inner = source.beginTransaction();
    source.updateState((state) => state + 1);
    expect(inner.commit()).toBeNull();
    expect(outer.commit()).toMatchObject({ revision: 1n });

    expect(source.getSnapshot()).toBe(2);
    expect(commits).toEqual([1n]);
    expect(source.scheduler.revision).toBe(1n);
    source.dispose();
  });

  it("rolls back source state and suppresses invalidation on cancellation", () => {
    const source = createTestFrameSource({
      initialState: "ready",
      render: (state) => element(state),
    });
    let notifications = 0;
    source.subscribe(() => {
      notifications += 1;
    });

    const transaction = source.beginTransaction();
    source.setState("discarded");
    transaction.rollback();

    expect(source.getSnapshot()).toBe("ready");
    expect(source.scheduler.pending).toBe(false);
    expect(notifications).toBe(0);
    expect(() =>
      source.transaction(() => {
        source.setState("failed");
        throw new Error("cancel");
      }),
    ).toThrow("cancel");
    expect(source.getSnapshot()).toBe("ready");
    expect(notifications).toBe(0);
    source.dispose();
  });

  it("coalesces deferred source and local-action changes", async () => {
    const scheduler = createSourceScheduler({ defer: "microtask" });
    const kinds: string[][] = [];
    scheduler.subscribe((commit) => {
      kinds.push(commit.changes.map((change) => change.kind));
    });

    scheduler.invalidate("source");
    scheduler.invalidate("local-action");
    expect(kinds).toEqual([]);
    await scheduler.whenIdle();

    expect(kinds).toEqual([["source", "local-action"]]);
    scheduler.dispose();
  });

  it("reports a failing deferred listener to onDeferredError", async () => {
    const failures: unknown[] = [];
    const scheduler = createSourceScheduler({
      defer: "microtask",
      onDeferredError: (cause) => failures.push(cause),
    });
    scheduler.subscribe(() => {
      throw new Error("listener failed");
    });

    scheduler.invalidate("source");
    await scheduler.whenIdle();

    expect(failures).toHaveLength(1);
    expect(failures[0]).toBeInstanceOf(AggregateError);
    scheduler.dispose();
  });

  it("batches stream and callback state changes through one scheduler", async () => {
    const stream = new AgentStreamController({
      entries: [
        {
          id: "answer",
          kind: "assistant",
          status: "running",
          content: "a",
        },
      ],
    });
    const source = createTestFrameSource({
      initialState: "ready",
      render: (state) => element(state),
    });
    const unsubscribe = stream.subscribe(() => source.invalidate("stream"));
    const commits: string[][] = [];
    source.scheduler.subscribe((commit) => {
      commits.push(commit.changes.map((change) => change.kind));
    });

    source.batch(() => {
      source.updateState(() => "updated");
      source.invalidate("local-action");
      expect(stream.appendText("answer", " stream").ok).toBe(true);
    });
    await settle();

    expect(commits).toEqual([["source", "local-action", "stream"]]);
    expect(source.getSnapshot()).toBe("updated");
    expect(stream.snapshot.entries[0]?.content).toBe("a stream");

    unsubscribe();
    source.dispose();
    stream.dispose();
  });
});
