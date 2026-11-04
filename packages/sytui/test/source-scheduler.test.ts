import { describe, expect, it } from "vitest";

import { AgentStreamController } from "@sytui/controllers";
import type { UIElement } from "../src/public-types.ts";
import { createControllerSource, createSourceScheduler } from "../src/index.ts";
import { createTestFrameSource } from "./support/frame-producer.ts";

function element(value: string): UIElement {
  return Object.freeze({
    kind: "text" as const,
    key: null,
    props: Object.freeze({ text: value }),
    children: Object.freeze([]),
  });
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

  it("batches stream and callback state changes through one bridge", async () => {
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
    const connected = createControllerSource({ source, controllers: { stream } });
    const commits: string[][] = [];
    connected.scheduler.subscribe((commit) => {
      commits.push(commit.changes.map((change) => change.kind));
    });

    connected.batch(() => {
      source.updateState(() => "updated");
      connected.invalidate("local-action");
      expect(stream.appendText("answer", " stream").ok).toBe(true);
    });
    await settle();

    expect(commits).toEqual([["source", "local-action", "stream"]]);
    expect(source.getSnapshot()).toBe("updated");
    expect(stream.snapshot.entries[0]?.content).toBe("a stream");

    connected.dispose();
    stream.dispose();
  });
});
