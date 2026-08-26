import { describe, expect, it } from "vitest";

import {
  NativeSliceScheduler,
  type NativeCommitAcknowledgement,
  type NativeSemanticEvent,
  type NativeSessionHandle,
} from "../src/index.ts";

function fakeSession(events: readonly NativeSemanticEvent[]): {
  readonly session: NativeSessionHandle;
  readonly committed: Uint8Array[];
  readonly disposed: () => boolean;
} {
  let disposed = false;
  const pending = [...events];
  const committed: Uint8Array[] = [];
  let wakeHandler: (() => void) | null = null;
  const acknowledgement: NativeCommitAcknowledgement = {
    accepted: true,
    transaction: "2",
    queued: 1,
    woke: true,
  };
  return {
    committed,
    disposed: () => disposed,
    session: {
      dispose: () => {
        disposed = true;
      },
      close: () => {
        disposed = true;
      },
      isDisposed: () => disposed,
      commit: (bytes) => {
        committed.push(bytes);
        wakeHandler?.();
        return acknowledgement;
      },
      drainEvents: (maximum) => pending.splice(0, maximum),
      pendingEvents: () => pending.length,
      feedInput: () => 0,
      drainInputEvents: () => new Uint8Array(),
      pendingInputEvents: () => 0,
      resize: () => ({ columns: 80, rows: 24, sequence: "1", woke: false }),
      drainOutput: () => new Uint8Array(),
      pendingOutput: () => 0,
      lastFrameRevision: () => null,
      diagnostics: () => ({
        disposed,
        pendingEvents: pending.length,
        pendingInputEvents: 0,
        pendingOutputBytes: 0,
        wakeCount: 1,
        lastFrameRevision: null,
      }),
      setWakeHandler: (handler) => {
        wakeHandler = handler;
      },
      wakeCount: () => 1,
    },
  };
}

function failingDisposalSession(
  fixture: ReturnType<typeof fakeSession>,
  clearFailure: Error,
  disposeFailure: Error,
): {
  readonly session: NativeSessionHandle;
  readonly clearAttempts: () => number;
  readonly disposeAttempts: () => number;
} {
  let clearAttempts = 0;
  let disposeAttempts = 0;
  return {
    clearAttempts: () => clearAttempts,
    disposeAttempts: () => disposeAttempts,
    session: {
      ...fixture.session,
      dispose: () => {
        disposeAttempts += 1;
        if (disposeAttempts === 1) throw disposeFailure;
        fixture.session.dispose();
      },
      setWakeHandler: (handler) => {
        if (handler === null) {
          clearAttempts += 1;
          if (clearAttempts === 1) throw clearFailure;
        }
      },
    },
  };
}

function requireAggregateError(value: unknown): AggregateError {
  if (value instanceof AggregateError) return value;
  throw new Error("expected aggregate disposal error");
}

describe("native slice scheduler", () => {
  it("drains one bounded batch, routes events, and submits reconciliation", async () => {
    const fixture = fakeSession([
      { kind: "commit", transaction: "1", nodeCount: 1 },
      { kind: "commit", transaction: "2", nodeCount: 2 },
    ]);
    const routed: string[] = [];
    const scheduler = new NativeSliceScheduler({
      session: fixture.session,
      maxDrain: 2,
      onEvent: (event) => {
        routed.push(event.transaction);
      },
      reconcile: () => new Uint8Array([1, 2]),
    });

    const report = await scheduler.wake();

    expect(routed).toEqual(["1", "2"]);
    expect(fixture.committed).toEqual([new Uint8Array([1, 2]), new Uint8Array([1, 2])]);
    expect(report).toMatchObject({ drained: 2, more: false, cancelled: false });
    expect(report.acknowledgement?.accepted).toBe(true);
  });

  it("serializes slow callbacks and does not poll without a wake", async () => {
    const fixture = fakeSession([{ kind: "commit", transaction: "1", nodeCount: 1 }]);
    let release: (() => void) | undefined;
    const callback = new Promise<void>((resolve) => {
      release = resolve;
    });
    const scheduler = new NativeSliceScheduler({
      session: fixture.session,
      onEvent: async () => callback,
    });

    const first = scheduler.wake();
    const second = scheduler.wake();
    expect(first).toBe(second);
    expect(fixture.committed).toHaveLength(0);
    release?.();
    await first;
    expect(fixture.committed).toHaveLength(0);
  });

  it("schedules another bounded slice when one wake finds more events", async () => {
    const fixture = fakeSession([
      { kind: "commit", transaction: "1", nodeCount: 1 },
      { kind: "commit", transaction: "2", nodeCount: 2 },
    ]);
    const resolveByTransaction = new Map<string, () => void>();
    const secondEventSeen = new Promise<void>((resolve) => {
      resolveByTransaction.set("2", resolve);
    });
    const routed: string[] = [];
    const scheduler = new NativeSliceScheduler({
      session: fixture.session,
      maxDrain: 1,
      onEvent: (event) => {
        routed.push(event.transaction);
        resolveByTransaction.get(event.transaction)?.();
      },
    });

    const first = await scheduler.wake();

    expect(first).toMatchObject({ drained: 1, more: true, cancelled: false });
    await secondEventSeen;
    expect(routed).toEqual(["1", "2"]);
    expect(fixture.session.pendingEvents()).toBe(0);
  });

  it("defers bounded follow-ups to an injected macrotask", async () => {
    const fixture = fakeSession([
      { kind: "commit", transaction: "1", nodeCount: 1 },
      { kind: "commit", transaction: "2", nodeCount: 2 },
    ]);
    const scheduled: Array<() => void> = [];
    const routed: string[] = [];
    const scheduler = new NativeSliceScheduler({
      session: fixture.session,
      maxDrain: 1,
      scheduleMacrotask: (task) => {
        scheduled.push(task);
      },
      onEvent: (event) => {
        routed.push(event.transaction);
      },
    });

    const first = await scheduler.wake();

    expect(first).toMatchObject({ drained: 1, more: true, cancelled: false });
    expect(routed).toEqual(["1"]);
    expect(scheduled).toHaveLength(1);

    scheduled.shift()?.();
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(routed).toEqual(["1", "2"]);
  });

  it("rearms when a wake arrives at the drain budget boundary", async () => {
    const firstEvent: NativeSemanticEvent = { kind: "commit", transaction: "1", nodeCount: 1 };
    const secondEvent: NativeSemanticEvent = { kind: "commit", transaction: "2", nodeCount: 2 };
    const pending: NativeSemanticEvent[] = [firstEvent];
    const scheduled: Array<() => void> = [];
    const routed: string[] = [];
    let wakeHandler: (() => void) | null = null;
    let pendingCalls = 0;
    const pendingResponses: Array<() => number> = [
      () => {
        pending.push(secondEvent);
        wakeHandler?.();
        return 0;
      },
      () => pending.length,
      () => pending.length,
      () => pending.length,
    ];
    const session: NativeSessionHandle = {
      dispose: () => undefined,
      close: () => undefined,
      isDisposed: () => false,
      commit: () => ({ accepted: true, transaction: "3", queued: 1, woke: true }),
      drainEvents: (maximum) => pending.splice(0, maximum),
      pendingEvents: () => {
        pendingCalls += 1;
        return pendingResponses[pendingCalls - 1]();
      },
      feedInput: () => 0,
      drainInputEvents: () => new Uint8Array(),
      pendingInputEvents: () => 0,
      resize: () => ({ columns: 80, rows: 24, sequence: "1", woke: false }),
      drainOutput: () => new Uint8Array(),
      pendingOutput: () => 0,
      lastFrameRevision: () => null,
      diagnostics: () => ({
        disposed: false,
        pendingEvents: pending.length,
        pendingInputEvents: 0,
        pendingOutputBytes: 0,
        wakeCount: 1,
        lastFrameRevision: null,
      }),
      setWakeHandler: (handler) => {
        wakeHandler = handler;
      },
      wakeCount: () => 1,
    };
    const scheduler = new NativeSliceScheduler({
      session,
      maxDrain: 1,
      scheduleMacrotask: (task) => scheduled.push(task),
      onEvent: (event) => {
        routed.push(event.transaction);
      },
    });

    const first = await scheduler.wake();

    expect(first).toMatchObject({ drained: 1, more: true, cancelled: false });
    expect(scheduled).toHaveLength(1);
    scheduled.shift()?.();
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(routed).toEqual(["1", "2"]);
  });

  it("rearms queued work after a native execution failure", async () => {
    const validEvent: NativeSemanticEvent = { kind: "commit", transaction: "2", nodeCount: 1 };
    const scheduled: Array<() => void> = [];
    const routed: string[] = [];
    let pending = 1;
    const drainSteps = [
      () => {
        pending = 1;
        throw new Error("native execution rejected the first batch");
      },
      () => {
        pending = 0;
        return [validEvent];
      },
    ] as const;
    let drainStep = 0;
    const session: NativeSessionHandle = {
      dispose: () => undefined,
      close: () => undefined,
      isDisposed: () => false,
      commit: () => ({ accepted: true, transaction: "3", queued: 1, woke: true }),
      drainEvents: () => drainSteps[drainStep++](),
      pendingEvents: () => pending,
      feedInput: () => 0,
      drainInputEvents: () => new Uint8Array(),
      pendingInputEvents: () => 0,
      resize: () => ({ columns: 80, rows: 24, sequence: "1", woke: false }),
      drainOutput: () => new Uint8Array(),
      pendingOutput: () => 0,
      lastFrameRevision: () => null,
      diagnostics: () => ({
        disposed: false,
        pendingEvents: pending,
        pendingInputEvents: 0,
        pendingOutputBytes: 0,
        wakeCount: 1,
        lastFrameRevision: null,
      }),
      setWakeHandler: () => undefined,
      wakeCount: () => 1,
    };
    const scheduler = new NativeSliceScheduler({
      session,
      scheduleMacrotask: (task) => scheduled.push(task),
      onEvent: (event) => {
        routed.push(event.transaction);
      },
    });

    await expect(scheduler.wake()).rejects.toThrow("native execution rejected the first batch");
    expect(scheduled).toHaveLength(1);

    scheduled.shift()?.();
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(routed).toEqual(["2"]);
    expect(session.pendingEvents()).toBe(0);
  });

  it("retains callback failures for automatic wake callers", async () => {
    const fixture = fakeSession([{ kind: "commit", transaction: "1", nodeCount: 1 }]);
    const failure = new Error("callback failed");
    const scheduler = new NativeSliceScheduler({
      session: fixture.session,
      onEvent: () => {
        throw failure;
      },
    });

    const report = await scheduler.wake();

    expect(report.failures).toBe(1);
    expect(scheduler.lastError).toBe(failure);
  });

  it("cancels before draining and disposes exactly once", async () => {
    const fixture = fakeSession([{ kind: "commit", transaction: "1", nodeCount: 1 }]);
    const controller = new AbortController();
    controller.abort();
    const scheduler = new NativeSliceScheduler({
      session: fixture.session,
      signal: controller.signal,
      onEvent: () => undefined,
    });

    await expect(scheduler.wake()).resolves.toMatchObject({ cancelled: true, drained: 0 });
    scheduler.dispose();
    scheduler.dispose();
    expect(fixture.disposed()).toBe(true);
  });

  it("cancels an in-flight reconciliation before submitting a batch", async () => {
    const fixture = fakeSession([{ kind: "commit", transaction: "1", nodeCount: 1 }]);
    let release: (() => void) | undefined;
    const reconciliation = new Promise<void>((resolve) => {
      release = resolve;
    });
    const scheduler = new NativeSliceScheduler({
      session: fixture.session,
      onEvent: () => undefined,
      reconcile: async () => {
        await reconciliation;
        return new Uint8Array([4]);
      },
    });

    const draining = scheduler.wake();
    await new Promise<void>((resolve) => setImmediate(resolve));
    scheduler.dispose();
    release?.();

    await expect(draining).resolves.toMatchObject({ cancelled: true });
    expect(fixture.committed).toHaveLength(0);
  });

  it("attempts both disposal stages and retries failures", () => {
    const fixture = fakeSession([]);
    const clearFailure = new Error("wake clear failed");
    const disposeFailure = new Error("session dispose failed");
    const failing = failingDisposalSession(fixture, clearFailure, disposeFailure);
    const scheduler = new NativeSliceScheduler({
      session: failing.session,
      onEvent: () => undefined,
    });

    let failure: unknown;
    try {
      scheduler.dispose();
    } catch (error: unknown) {
      failure = error;
    }
    const aggregate = requireAggregateError(failure);
    expect(aggregate.errors).toEqual([clearFailure, disposeFailure]);
    expect(failing.clearAttempts()).toBe(1);
    expect(failing.disposeAttempts()).toBe(1);

    expect(() => scheduler.dispose()).not.toThrow();
    expect(failing.clearAttempts()).toBe(2);
    expect(failing.disposeAttempts()).toBe(2);
    expect(() => scheduler.dispose()).not.toThrow();
  });
});
