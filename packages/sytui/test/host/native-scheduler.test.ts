import { describe, expect, it } from "vitest";

import {
  NativeSliceScheduler,
  type NativeCommitSubmission,
  type NativeSemanticEvent,
  type NativeSessionHandle,
} from "../../src/host/index.ts";

function fakeSession(
  events: readonly NativeSemanticEvent[],
  inputBatches: readonly Uint8Array[] = [],
): {
  readonly session: NativeSessionHandle;
  readonly committed: Uint8Array[];
  readonly enqueue: (event: NativeSemanticEvent) => void;
  readonly disposed: () => boolean;
} {
  let disposed = false;
  const pending = [...events];
  const pendingInput = [...inputBatches];
  const committed: Uint8Array[] = [];
  let wakeHandler: (() => void) | null = null;
  let nextTransaction = 2;
  return {
    committed,
    enqueue: (event) => {
      pending.push(event);
      wakeHandler?.();
    },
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
        return {
          accepted: true,
          transaction: String(nextTransaction++),
          queued: 1,
          woke: true,
        };
      },
      drainEvents: (maximum) => pending.splice(0, maximum),
      pendingEvents: () => pending.length,
      feedInput: () => 0,
      drainInputEvents: (maximum) => pendingInput.splice(0, maximum)[0] ?? new Uint8Array(),
      pendingInputEvents: () => pendingInput.length,
      resize: () => ({ columns: 80, rows: 24, sequence: "1", woke: false }),
      drainOutput: () => new Uint8Array(),
      pendingOutput: () => 0,
      lastFrameRevision: () => null,
      diagnostics: () => ({
        disposed,
        pendingEvents: pending.length,
        pendingInputEvents: pendingInput.length,
        pendingOutputBytes: 0,
        wakeCount: 1,
        lastFrameRevision: null,
        frameWarnings: [],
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

function recoveryFailureSession(
  failure: Error,
  requiresRecovery = true,
): {
  readonly session: NativeSessionHandle;
  readonly disposed: () => boolean;
} {
  let disposed = false;
  let pendingFailure = true;
  let failedTransaction: string | null = null;
  let recoveryRequired = false;
  const session: NativeSessionHandle = {
    dispose: () => {
      disposed = true;
    },
    close: () => {
      disposed = true;
    },
    isDisposed: () => disposed,
    commit: () => ({ accepted: true, transaction: "2", queued: 1, woke: true }),
    drainEvents: () => {
      if (pendingFailure) {
        pendingFailure = false;
        failedTransaction = "1";
        recoveryRequired = requiresRecovery;
        throw failure;
      }
      return [];
    },
    pendingEvents: () => (pendingFailure ? 1 : 0),
    pendingReadyEvents: () => (pendingFailure ? 1 : 0),
    failedCommitTransaction: () => {
      const transaction = failedTransaction;
      failedTransaction = null;
      recoveryRequired = false;
      return transaction;
    },
    failedCommitRequiresRecovery: () => recoveryRequired,
    feedInput: () => 0,
    drainInputEvents: () => new Uint8Array(),
    pendingInputEvents: () => 0,
    pendingReadyInputEvents: () => 0,
    resize: () => ({ columns: 80, rows: 24, sequence: "1", woke: false }),
    drainOutput: () => new Uint8Array(),
    pendingOutput: () => 0,
    lastFrameRevision: () => null,
    diagnostics: () => ({
      disposed,
      pendingEvents: pendingFailure ? 1 : 0,
      pendingInputEvents: 0,
      pendingOutputBytes: 0,
      wakeCount: 1,
      lastFrameRevision: null,
      frameWarnings: [],
    }),
    setWakeHandler: () => undefined,
    wakeCount: () => 1,
  };
  return { disposed: () => disposed, session };
}

function requireAggregateError(value: unknown): AggregateError {
  if (value instanceof AggregateError) return value;
  throw new Error("expected aggregate disposal error");
}

type WakeHandlerRef = { current: (() => void) | null };

function wrapWakeHandler(
  handler: (() => void) | null,
  beforeWake: () => void,
): (() => void) | null {
  if (handler === null) return null;
  return () => {
    beforeWake();
    handler();
  };
}

function invokeWakeHandler(reference: WakeHandlerRef): void {
  const handler = reference.current;
  if (handler === null) throw new Error("wake handler was not registered");
  handler();
}

function oneResizeBatch(sequence: number): Uint8Array {
  const bytes = new Uint8Array(23);
  bytes.set([0x53, 0x59, 0x54, 0x45]);
  bytes[4] = 0;
  bytes[5] = 0;
  bytes[6] = 1;
  bytes[7] = 0;
  bytes[8] = 1;
  bytes[9] = 0;
  bytes[10] = 3;
  bytes[11] = sequence & 0xff;
  bytes[12] = (sequence >>> 8) & 0xff;
  bytes[13] = (sequence >>> 16) & 0xff;
  bytes[14] = (sequence >>> 24) & 0xff;
  bytes[19] = 80;
  bytes[21] = 24;
  return bytes;
}

const duplicateContext = {
  sessionGeneration: "1",
  sceneRevision: "1",
  rootEpoch: "1",
  columns: 80,
  rows: 24,
  fullFrame: true,
} as const;

function queuedReconcile<T>(submissions: readonly T[]): () => T | null {
  let index = 0;
  return () => submissions[index++] ?? null;
}

describe("native slice scheduler", () => {
  it("rejects invalid raw-JS session ownership before installing a wake handler", () => {
    const fixture = fakeSession([]);
    let wakeHandlerCalls = 0;
    const session = {
      ...fixture.session,
      setWakeHandler: (): void => {
        wakeHandlerCalls += 1;
      },
    };
    const rawOptions = {
      session,
      sessionOwnership: "not-a-real-owner",
    };

    const construct = (): void => {
      Reflect.construct(NativeSliceScheduler, [rawOptions]);
    };
    expect(construct).toThrowError(
      new TypeError('native sessionOwnership must be "app" or "caller"'),
    );
    expect(wakeHandlerCalls).toBe(0);
    expect(fixture.disposed()).toBe(false);
  });

  it("delivers a burst through one batch callback and one reconciliation", async () => {
    const fixture = fakeSession([
      { kind: "commit", transaction: "1", nodeCount: 1 },
      { kind: "commit", transaction: "2", nodeCount: 2 },
      { kind: "commit", transaction: "3", nodeCount: 3 },
    ]);
    const batches: NativeSemanticEvent[][] = [];
    const reconciled: NativeSemanticEvent[][] = [];
    const scheduler = new NativeSliceScheduler({
      session: fixture.session,
      maxDrain: 3,
      onEvents: (events) => {
        batches.push([...events]);
      },
      reconcile: (events) => {
        reconciled.push([...events]);
        return null;
      },
    });

    const report = await scheduler.wake();

    expect(batches).toHaveLength(1);
    expect(batches[0]?.map((event) => event.transaction)).toEqual(["1", "2", "3"]);
    expect(reconciled).toHaveLength(1);
    expect(reconciled[0]?.map((event) => event.transaction)).toEqual(["1", "2", "3"]);
    expect(report).toMatchObject({ commitDrained: 3, inputDrained: 0, more: false });
    scheduler.dispose();
  });

  it("coalesces reentrant wakes with the active bounded drain", async () => {
    const fixture = fakeSession([{ kind: "commit", transaction: "1", nodeCount: 1 }]);
    let nested: Promise<unknown> | undefined;
    const schedulerRef: { current: NativeSliceScheduler | undefined } = { current: undefined };
    const scheduler = new NativeSliceScheduler({
      session: fixture.session,
      onEvents: () => {
        nested = schedulerRef.current?.wake();
      },
    });
    schedulerRef.current = scheduler;

    const first = scheduler.wake();
    await first;

    expect(nested).toBe(first);
    expect(scheduler.lastError).toBeNull();
    scheduler.dispose();
  });

  it("retains a reentrant mutation for the next bounded turn", async () => {
    const fixture = fakeSession([{ kind: "commit", transaction: "1", nodeCount: 1 }]);
    const scheduled: Array<() => void> = [];
    const routed: string[] = [];
    const reentrantMutations: NativeSemanticEvent[] = [
      { kind: "commit", transaction: "2", nodeCount: 2 },
    ];
    const scheduler = new NativeSliceScheduler({
      session: fixture.session,
      maxDrain: 1,
      scheduleMacrotask: (task) => scheduled.push(task),
      onEvents: (events) => {
        routed.push(...events.slice(0, 1).map((event) => event.transaction));
        reentrantMutations.splice(0, 1).forEach((event) => fixture.enqueue(event));
      },
    });

    const first = await scheduler.wake();

    expect(first).toMatchObject({ drained: 1, more: true });
    expect(routed).toEqual(["1"]);
    scheduled.shift()?.();
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(routed).toEqual(["1", "2"]);
    scheduler.dispose();
  });

  it("alternates commit and input turns so input cannot starve", async () => {
    const fixture = fakeSession(
      [
        { kind: "commit", transaction: "1", nodeCount: 1 },
        { kind: "commit", transaction: "2", nodeCount: 2 },
        { kind: "commit", transaction: "3", nodeCount: 3 },
      ],
      [oneResizeBatch(7)],
    );
    const scheduled: Array<() => void> = [];
    const order: string[] = [];
    const scheduler = new NativeSliceScheduler({
      session: fixture.session,
      maxDrain: 1,
      priority: "commit",
      scheduleMacrotask: (task) => scheduled.push(task),
      onEvents: (events) => {
        order.push(...events.slice(0, 1).map((event) => `commit:${event.transaction}`));
      },
      onInput: (batch) => {
        order.push(...batch.events.slice(0, 1).map((event) => `input:${String(event.sequence)}`));
      },
    });

    const first = await scheduler.wake();
    expect(first).toMatchObject({
      priority: "commit",
      commitDrained: 1,
      inputDrained: 0,
      more: true,
    });
    expect(order).toEqual(["commit:1"]);
    scheduled.shift()?.();
    await new Promise<void>((resolve) => setImmediate(resolve));

    expect(order).toEqual(["commit:1", "input:7"]);
    expect(fixture.session.pendingInputEvents()).toBe(0);
    scheduler.dispose();
  });

  it("drains one bounded batch, routes events, and submits reconciliation", async () => {
    const fixture = fakeSession([
      { kind: "commit", transaction: "1", nodeCount: 1 },
      { kind: "commit", transaction: "2", nodeCount: 2 },
    ]);
    const routed: string[] = [];
    const scheduler = new NativeSliceScheduler({
      session: fixture.session,
      maxDrain: 2,
      onEvents: (events) => {
        for (const event of events) {
          routed.push(event.transaction);
        }
      },
      reconcile: () => new Uint8Array([1, 2]),
    });

    const report = await scheduler.wake();

    expect(routed).toEqual(["1", "2"]);
    expect(fixture.committed).toEqual([new Uint8Array([1, 2])]);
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
      onEvents: async () => callback,
    });

    const first = scheduler.wake();
    const second = scheduler.wake();
    expect(first).toBe(second);
    expect(fixture.committed).toHaveLength(0);
    release?.();
    await first;
    expect(fixture.committed).toHaveLength(0);
  });

  it("stays responsive while a native worker render is delayed", async () => {
    let ready = 0;
    const wakeHandler: { current: (() => void) | null } = { current: null };
    let drainCalls = 0;
    let disposed = false;
    const session: NativeSessionHandle = {
      dispose: () => {
        disposed = true;
      },
      close: () => {
        disposed = true;
      },
      isDisposed: () => disposed,
      commit: () => ({ accepted: true, transaction: "1", queued: 1, woke: true }),
      drainEvents: () => {
        drainCalls += 1;
        ready = 0;
        return [{ kind: "commit", transaction: "1", nodeCount: 1 }];
      },
      pendingEvents: () => 1,
      pendingReadyEvents: () => ready,
      feedInput: () => 0,
      drainInputEvents: () => new Uint8Array(),
      pendingInputEvents: () => 0,
      pendingReadyInputEvents: () => 0,
      resize: () => ({ columns: 80, rows: 24, sequence: "1", woke: false }),
      drainOutput: () => new Uint8Array(),
      pendingOutput: () => 0,
      lastFrameRevision: () => null,
      diagnostics: () => ({
        disposed,
        pendingEvents: 1,
        pendingInputEvents: 0,
        pendingOutputBytes: 0,
        wakeCount: 1,
        lastFrameRevision: null,
        frameWarnings: [],
      }),
      setWakeHandler: (handler) => {
        wakeHandler.current = wrapWakeHandler(handler, () => {
          ready = 1;
        });
      },
      wakeCount: () => 1,
    };
    const routed: string[] = [];
    const scheduler = new NativeSliceScheduler({
      session,
      onEvents: (events) => {
        for (const event of events) {
          routed.push(event.transaction);
        }
      },
    });

    const delayed = await scheduler.wake();
    expect(delayed).toMatchObject({ drained: 0, more: false, cancelled: false });
    expect(drainCalls).toBe(0);
    expect(routed).toEqual([]);

    invokeWakeHandler(wakeHandler);
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(routed).toEqual(["1"]);
    scheduler.dispose();
  });

  it("rejects an idle barrier when delayed worker completion fails", async () => {
    const failure = new Error("native worker completion failed");
    let ready = 0;
    let pending = 1;
    let disposed = false;
    const wakeHandler: WakeHandlerRef = { current: null };
    const session: NativeSessionHandle = {
      dispose: () => {
        disposed = true;
      },
      close: () => {
        disposed = true;
      },
      isDisposed: () => disposed,
      commit: () => ({ accepted: true, transaction: "1", queued: 1, woke: true }),
      drainEvents: () => {
        pending = 0;
        ready = 0;
        throw failure;
      },
      pendingEvents: () => pending,
      pendingReadyEvents: () => ready,
      feedInput: () => 0,
      drainInputEvents: () => new Uint8Array(),
      pendingInputEvents: () => 0,
      pendingReadyInputEvents: () => 0,
      resize: () => ({ columns: 80, rows: 24, sequence: "1", woke: false }),
      drainOutput: () => new Uint8Array(),
      pendingOutput: () => 0,
      lastFrameRevision: () => null,
      diagnostics: () => ({
        disposed,
        pendingEvents: pending,
        pendingInputEvents: 0,
        pendingOutputBytes: 0,
        wakeCount: 1,
        lastFrameRevision: null,
        frameWarnings: [],
      }),
      setWakeHandler: (handler) => {
        wakeHandler.current = handler;
      },
      wakeCount: () => 1,
    };
    const scheduler = new NativeSliceScheduler({ session });

    await scheduler.wake();
    const idle = scheduler.waitForIdle();
    const concurrent = Array.from({ length: 128 }, () => scheduler.waitForIdle());
    expect(concurrent.every((waiter) => waiter === idle)).toBe(true);
    ready = 1;
    invokeWakeHandler(wakeHandler);

    await Promise.all(
      [idle, ...concurrent].map(async (waiter) => {
        await expect(waiter).rejects.toBe(failure);
      }),
    );
    expect(scheduler.lastError).toBe(failure);
    const future = Array.from({ length: 128 }, () => scheduler.waitForIdle());
    await Promise.all(
      future.map(async (waiter) => {
        await expect(waiter).rejects.toBe(failure);
      }),
    );
    await expect(scheduler.disposeAsync()).rejects.toBe(failure);
  });

  it("fails closed when recovery-required output has no recovery submission", async () => {
    const failure = new Error("native output recovery submission missing");
    const fixture = recoveryFailureSession(failure);
    const scheduler = new NativeSliceScheduler({
      session: fixture.session,
      onCommitFailure: () => undefined,
    });

    await expect(scheduler.wake()).rejects.toBe(failure);
    await expect(scheduler.waitForIdle()).rejects.toBe(failure);
    await expect(scheduler.disposeAsync()).rejects.toBe(failure);
    expect(fixture.disposed()).toBe(true);
  });

  it("does not classify an ordinary execution failure as output recovery", async () => {
    const failure = new Error("native execution failed");
    const fixture = recoveryFailureSession(failure, false);
    const recoveryStates: boolean[] = [];
    const scheduler = new NativeSliceScheduler({
      session: fixture.session,
      onCommitFailure: (_transaction, recoveryRequired) => {
        recoveryStates.push(recoveryRequired === true);
        return undefined;
      },
    });

    await expect(scheduler.wake()).rejects.toBe(failure);
    expect(recoveryStates).toEqual([false]);
    expect(fixture.disposed()).toBe(false);
    await expect(scheduler.disposeAsync()).rejects.toBe(failure);
    expect(fixture.disposed()).toBe(true);
  });

  it("links a changed recovery acknowledgement to its failed admission", async () => {
    const failure = new Error("native output recovery failed");
    const fixture = recoveryFailureSession(failure);
    const admissions: Array<readonly [string, string | undefined]> = [];
    const scheduler = new NativeSliceScheduler({
      session: fixture.session,
      onCommitFailure: () => ({ submission: Uint8Array.of(9), recoveryFor: "1" }),
      onCommitAdmitted: (acknowledgement, _submission, recoveryFor) => {
        admissions.push([acknowledgement.transaction, recoveryFor]);
      },
    });

    await expect(scheduler.wake()).resolves.toMatchObject({ drained: 0 });
    expect(admissions).toEqual([["2", "1"]]);
    await scheduler.disposeAsync();
  });

  it("fails closed when recovery admission is rejected", async () => {
    const failure = new Error("native output recovery failed");
    const fixture = recoveryFailureSession(failure);
    const session: NativeSessionHandle = {
      ...fixture.session,
      commit: () => ({ accepted: false, transaction: "2", queued: 0, woke: false }),
    };
    const scheduler = new NativeSliceScheduler({
      session,
      onCommitFailure: () => ({ submission: Uint8Array.of(9), recoveryFor: "1" }),
    });

    await expect(scheduler.wake()).rejects.toThrow("session rejected the recovery commit");
    await expect(scheduler.disposeAsync()).rejects.toThrow("session rejected the recovery commit");
    expect(fixture.disposed()).toBe(true);
  });

  it("fails closed when recovery admission publication throws", async () => {
    const failure = new Error("native output recovery failed");
    const publicationFailure = new Error("recovery admission publication failed");
    const fixture = recoveryFailureSession(failure);
    const scheduler = new NativeSliceScheduler({
      session: fixture.session,
      onCommitFailure: () => ({ submission: Uint8Array.of(9), recoveryFor: "1" }),
      onCommitAdmitted: () => {
        throw publicationFailure;
      },
    });

    await expect(scheduler.wake()).rejects.toBe(publicationFailure);
    await expect(scheduler.disposeAsync()).rejects.toBe(publicationFailure);
    expect(fixture.disposed()).toBe(true);
  });

  it("rejects current and future idle barriers when follow-up scheduling fails", async () => {
    const failure = new Error("native follow-up scheduling failed");
    const fixture = fakeSession([
      { kind: "commit", transaction: "1", nodeCount: 1 },
      { kind: "commit", transaction: "2", nodeCount: 2 },
    ]);
    const scheduler = new NativeSliceScheduler({
      session: fixture.session,
      maxDrain: 1,
      scheduleMacrotask: () => {
        throw failure;
      },
    });

    const first = await scheduler.wake();
    expect(first.more).toBe(true);
    const idle = scheduler.waitForIdle();
    await expect(idle).rejects.toBe(failure);
    await expect(scheduler.waitForIdle()).rejects.toBe(failure);
    expect(fixture.session.pendingEvents()).toBe(1);
    await expect(scheduler.disposeAsync()).rejects.toBe(failure);
  });

  it("shares one idle barrier promise across concurrent callers", async () => {
    const fixture = fakeSession([{ kind: "commit", transaction: "1", nodeCount: 1 }]);
    const scheduler = new NativeSliceScheduler({ session: fixture.session });

    const first = scheduler.waitForIdle();
    const concurrent = Array.from({ length: 1024 }, () => scheduler.waitForIdle());
    expect(concurrent.every((waiter) => waiter === first)).toBe(true);

    await scheduler.wake();
    await Promise.all([first, ...concurrent]);
    scheduler.dispose();
  });

  it("settles shared waiters across 300 native generations", async () => {
    const fixture = fakeSession([]);
    const routed: string[] = [];
    const scheduler = new NativeSliceScheduler({
      session: fixture.session,
      onEvents: (events) => {
        for (const event of events) {
          routed.push(event.transaction);
        }
      },
    });

    for (let generation = 1; generation <= 300; generation += 1) {
      fixture.enqueue({ kind: "commit", transaction: String(generation), nodeCount: generation });
      const first = scheduler.waitForIdle();
      const concurrent = Array.from({ length: 128 }, () => scheduler.waitForIdle());
      expect(concurrent.every((waiter) => waiter === first)).toBe(true);
      await Promise.all([first, ...concurrent]);
    }

    expect(routed).toHaveLength(300);
    expect(fixture.session.pendingEvents()).toBe(0);
    scheduler.dispose();
  });

  it("rejects an idle barrier when disposal fails", async () => {
    const fixture = fakeSession([{ kind: "commit", transaction: "1", nodeCount: 1 }]);
    const clearFailure = new Error("wake clear failed while cancelling");
    const disposeFailure = new Error("session dispose failed while cancelling");
    const failing = failingDisposalSession(fixture, clearFailure, disposeFailure);
    const scheduler = new NativeSliceScheduler({ session: failing.session });
    const idle = scheduler.waitForIdle();

    expect(() => scheduler.dispose()).toThrow(AggregateError);
    await expect(idle).rejects.toMatchObject({
      errors: [clearFailure, disposeFailure],
    });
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
      onEvents: (events) => {
        for (const event of events) {
          routed.push(event.transaction);
          resolveByTransaction.get(event.transaction)?.();
        }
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
      onEvents: (events) => {
        for (const event of events) {
          routed.push(event.transaction);
        }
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

  it("does not duplicate a queued follow-up when an explicit wake drains first", async () => {
    const fixture = fakeSession([
      { kind: "commit", transaction: "1", nodeCount: 1 },
      { kind: "commit", transaction: "2", nodeCount: 2 },
    ]);
    const scheduled: Array<() => void> = [];
    const routed: string[] = [];
    const scheduler = new NativeSliceScheduler({
      session: fixture.session,
      maxDrain: 1,
      scheduleMacrotask: (task) => scheduled.push(task),
      onEvents: (events) => {
        for (const event of events) {
          routed.push(event.transaction);
        }
      },
    });

    await expect(scheduler.wake()).resolves.toMatchObject({ more: true });
    expect(scheduled).toHaveLength(1);
    await expect(scheduler.wake()).resolves.toMatchObject({ more: false });
    await scheduler.waitForIdle();
    expect(routed).toEqual(["1", "2"]);

    scheduled.shift()?.();
    await Promise.resolve();
    expect(routed).toEqual(["1", "2"]);
    scheduler.dispose();
  });

  it("rearms a wake that lands after an empty report before active retirement", async () => {
    const fixture = fakeSession([{ kind: "commit", transaction: "1", nodeCount: 1 }]);
    const lateEvent: NativeSemanticEvent = { kind: "commit", transaction: "2", nodeCount: 2 };
    const scheduled: Array<() => void> = [];
    const routed: string[] = [];
    const pendingReadActions: Array<(() => void) | undefined> = [
      undefined,
      () => queueMicrotask(() => fixture.enqueue(lateEvent)),
    ];
    const session: NativeSessionHandle = {
      ...fixture.session,
      pendingEvents: () => {
        pendingReadActions.shift()?.();
        return fixture.session.pendingEvents();
      },
    };
    const scheduler = new NativeSliceScheduler({
      session,
      scheduleMacrotask: (task) => scheduled.push(task),
      onEvents: (events) => {
        for (const event of events) {
          routed.push(event.transaction);
        }
      },
    });

    const first = await scheduler.wake();

    expect(first).toMatchObject({ drained: 1, more: false, cancelled: false });
    expect(scheduled).toHaveLength(1);
    expect(routed).toEqual(["1"]);

    const idle = scheduler.waitForIdle();
    let idleSettled = false;
    void idle.then(() => {
      idleSettled = true;
      return undefined;
    });
    await Promise.resolve();
    expect(idleSettled).toBe(false);

    scheduled.shift()?.();
    await idle;
    expect(routed).toEqual(["1", "2"]);
    expect(scheduled).toHaveLength(0);
    scheduler.dispose();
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
        frameWarnings: [],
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
      onEvents: (events) => {
        for (const event of events) {
          routed.push(event.transaction);
        }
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
        frameWarnings: [],
      }),
      setWakeHandler: () => undefined,
      wakeCount: () => 1,
    };
    const scheduler = new NativeSliceScheduler({
      session,
      scheduleMacrotask: (task) => scheduled.push(task),
      onEvents: (events) => {
        for (const event of events) {
          routed.push(event.transaction);
        }
      },
    });

    await expect(scheduler.wake()).rejects.toThrow("native execution rejected the first batch");
    expect(scheduled).toHaveLength(1);

    scheduled.shift()?.();
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(routed).toEqual(["2"]);
    expect(session.pendingEvents()).toBe(0);
  });

  it("does not retry a consumed terminal drain failure", async () => {
    const failure = new Error("native worker is permanently failed");
    const scheduled: Array<() => void> = [];
    let pending = 1;
    let drainCalls = 0;
    let disposed = false;
    const session: NativeSessionHandle = {
      dispose: () => {
        disposed = true;
      },
      close: () => {
        disposed = true;
      },
      isDisposed: () => disposed,
      commit: () => ({ accepted: true, transaction: "2", queued: 1, woke: true }),
      drainEvents: () => {
        drainCalls += 1;
        pending = 0;
        throw failure;
      },
      pendingEvents: () => pending,
      pendingReadyEvents: () => pending,
      feedInput: () => 0,
      drainInputEvents: () => new Uint8Array(),
      pendingInputEvents: () => 0,
      pendingReadyInputEvents: () => 0,
      resize: () => ({ columns: 80, rows: 24, sequence: "1", woke: false }),
      drainOutput: () => new Uint8Array(),
      pendingOutput: () => 0,
      lastFrameRevision: () => null,
      diagnostics: () => ({
        disposed,
        pendingEvents: pending,
        pendingInputEvents: 0,
        pendingOutputBytes: 0,
        wakeCount: 1,
        lastFrameRevision: null,
        frameWarnings: [],
      }),
      setWakeHandler: () => undefined,
      wakeCount: () => 1,
    };
    const scheduler = new NativeSliceScheduler({
      session,
      scheduleMacrotask: (task) => scheduled.push(task),
    });

    let observed: unknown;
    try {
      await scheduler.wake();
    } catch (error: unknown) {
      observed = error;
    }
    expect(observed).toBe(failure);
    expect(drainCalls).toBe(1);
    expect(scheduled).toHaveLength(0);
    let disposeFailure: unknown;
    try {
      scheduler.dispose();
    } catch (error: unknown) {
      disposeFailure = error;
    }
    expect(disposeFailure).toBe(failure);
  });

  it("retains callback failures for automatic wake callers", async () => {
    const fixture = fakeSession([{ kind: "commit", transaction: "1", nodeCount: 1 }]);
    const failure = new Error("callback failed");
    const scheduler = new NativeSliceScheduler({
      session: fixture.session,
      onEvents: () => {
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
      onEvents: () => undefined,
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
      onEvents: () => undefined,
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

  it("retries each disposal stage after a transient failure", async () => {
    const fixture = fakeSession([]);
    const clearFailure = new Error("wake clear failed");
    const disposeFailure = new Error("session dispose failed");
    const failing = failingDisposalSession(fixture, clearFailure, disposeFailure);
    const scheduler = new NativeSliceScheduler({
      session: failing.session,
      onEvents: () => undefined,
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

    await expect(scheduler.disposeAsync()).resolves.toBeUndefined();
    expect(failing.clearAttempts()).toBe(2);
    expect(failing.disposeAttempts()).toBe(2);
    expect(fixture.disposed()).toBe(true);
  });

  it("retries when a session remains active after disposal returns", async () => {
    const fixture = fakeSession([]);
    let disposeAttempts = 0;
    const disposeActions: Array<() => void> = [() => undefined, () => fixture.session.dispose()];
    const session: NativeSessionHandle = {
      ...fixture.session,
      dispose: () => {
        disposeAttempts += 1;
        disposeActions.shift()?.();
      },
    };
    const scheduler = new NativeSliceScheduler({ session, onEvents: () => undefined });

    await expect(scheduler.disposeAsync()).rejects.toThrow(
      "native scheduler session remained active after disposal",
    );
    await expect(scheduler.disposeAsync()).resolves.toBeUndefined();
    expect(disposeAttempts).toBe(2);
    expect(fixture.disposed()).toBe(true);
  });

  it("awaits the final flush and shares one idempotent disposal operation", async () => {
    const fixture = fakeSession([]);
    let release: (() => void) | undefined;
    const flushed = new Promise<void>((resolve) => {
      release = resolve;
    });
    let flushCalls = 0;
    const scheduler = new NativeSliceScheduler({
      session: fixture.session,
      beforeSessionDispose: async () => {
        flushCalls += 1;
        await flushed;
      },
    });

    scheduler.dispose();
    scheduler.dispose();
    const first = scheduler.disposeAsync();
    const second = scheduler.disposeAsync();
    expect(second).toBe(first);
    expect(flushCalls).toBe(1);
    expect(fixture.disposed()).toBe(false);

    release?.();
    await first;
    expect(fixture.disposed()).toBe(true);
    expect(flushCalls).toBe(1);
    scheduler.dispose();
    expect(fixture.disposed()).toBe(true);
  });

  it("fails closed for a full-frame admission even when recovery is not required", async () => {
    const failure = new Error("native full-frame worker failed");
    const fixture = fullFrameFailureFixture(failure);
    let failureCallbacks = 0;
    let terminalCallbacks = 0;
    const scheduler = new NativeSliceScheduler({
      session: fixture.session,
      onCommitFailure: () => {
        failureCallbacks += 1;
        return Uint8Array.of(9);
      },
      onTerminalFailure: () => {
        terminalCallbacks += 1;
      },
      reconcile: () => ({ bytes: Uint8Array.of(1), context: fixture.context }),
    });

    await expect(scheduler.wake()).resolves.toMatchObject({ more: true });
    await expect(scheduler.wake()).rejects.toBe(failure);
    await expect(scheduler.disposeAsync()).rejects.toBe(failure);

    expect(fixture.committed).toEqual([Uint8Array.of(1)]);
    expect(failureCallbacks).toBe(1);
    expect(terminalCallbacks).toBe(1);
    expect(fixture.disposeCalls()).toBe(1);
  });

  it("fails closed when a full-frame admission rejects", async () => {
    const fixture = fullFrameAdmissionFailureFixture();
    let terminalCallbacks = 0;
    let errorCallbacks = 0;
    const scheduler = new NativeSliceScheduler({
      session: fixture.session,
      onError: () => {
        errorCallbacks += 1;
      },
      onTerminalFailure: () => {
        terminalCallbacks += 1;
      },
      reconcile: () => ({ bytes: Uint8Array.of(1), context: fixture.context }),
    });

    await expect(scheduler.wake()).rejects.toMatchObject({
      message: "native session rejected an admitted commit",
    });
    expect(scheduler.closed).toBe(true);
    await expect(scheduler.wake()).resolves.toMatchObject({ cancelled: true });
    await expect(scheduler.disposeAsync()).rejects.toMatchObject({
      message: "native session rejected an admitted commit",
    });

    expect(errorCallbacks).toBe(0);
    expect(terminalCallbacks).toBe(1);
    expect(fixture.disposeCalls()).toBe(1);
  });

  it("fails closed when direct full-frame admission throws", async () => {
    const fixture = fakeSession([{ kind: "commit", transaction: "seed", nodeCount: 0 }]);
    const failure = new Error("native full-frame admission threw");
    let terminalCallbacks = 0;
    const session: NativeSessionHandle = {
      ...fixture.session,
      commitWithContext: () => {
        throw failure;
      },
    };
    const scheduler = new NativeSliceScheduler({
      session,
      onTerminalFailure: () => {
        terminalCallbacks += 1;
      },
      reconcile: () => ({ bytes: Uint8Array.of(1), context: duplicateContext }),
    });

    await expect(scheduler.wake()).rejects.toBe(failure);
    await expect(scheduler.disposeAsync()).rejects.toBe(failure);

    expect(scheduler.closed).toBe(true);
    expect(terminalCallbacks).toBe(1);
    expect(fixture.disposed()).toBe(true);
  });

  it("preserves an acknowledgement transaction getter failure", async () => {
    const fixture = fakeSession([{ kind: "commit", transaction: "seed", nodeCount: 0 }]);
    const sentinel = new Error("transaction getter failed");
    const acknowledgement = {
      accepted: true,
      get transaction(): string {
        throw sentinel;
      },
      queued: 1,
      woke: true,
    };
    const terminalFailures: unknown[] = [];
    const scheduler = new NativeSliceScheduler({
      session: {
        ...fixture.session,
        commit: () => acknowledgement,
      },
      onTerminalFailure: (error) => terminalFailures.push(error),
      reconcile: () => Uint8Array.of(1),
    });

    await expect(scheduler.wake()).rejects.toBe(sentinel);
    expect(terminalFailures).toEqual([sentinel]);
    await expect(scheduler.disposeAsync()).rejects.toBe(sentinel);
  });

  it("recovers an identified ordinary admission while a full-frame admission is pending", async () => {
    const failure = new Error("native ordinary worker failed beside a full-frame admission");
    const fixture = concurrentAdmissionFailureFixture(failure);
    const failureAdmissions: Array<{
      readonly transaction: string | null;
      readonly recoveryRequired: boolean | undefined;
    }> = [];
    let terminalCallbacks = 0;
    const submissions = [
      { bytes: Uint8Array.of(1), context: fixture.context },
      { bytes: Uint8Array.of(2) },
    ] as const;
    let submissionIndex = 0;
    const scheduler = new NativeSliceScheduler({
      session: fixture.session,
      maxDrain: 1,
      onEvents: () => undefined,
      onCommitFailure: (transaction, recoveryRequired) => {
        failureAdmissions.push({ transaction, recoveryRequired });
        return Uint8Array.of(3);
      },
      onTerminalFailure: () => {
        terminalCallbacks += 1;
      },
      reconcile: () => submissions[submissionIndex++],
    });

    await expect(scheduler.wake()).resolves.toMatchObject({ commitDrained: 1, more: true });
    await expect(scheduler.wake()).resolves.toMatchObject({ commitDrained: 1, more: true });
    await expect(scheduler.wake()).resolves.toMatchObject({ commitDrained: 0, more: false });
    await expect(scheduler.disposeAsync()).resolves.toBeUndefined();

    expect(failureAdmissions).toEqual([{ transaction: "ordinary", recoveryRequired: false }]);
    expect(terminalCallbacks).toBe(0);
    expect(fixture.committed).toEqual([Uint8Array.of(1), Uint8Array.of(2), Uint8Array.of(3)]);
    expect(fixture.disposeCalls()).toBe(1);
  });

  for (const [label, first, second] of [
    [
      "ordinary before full-frame",
      { bytes: Uint8Array.of(1) },
      { bytes: Uint8Array.of(2), context: duplicateContext },
    ],
    [
      "full-frame before ordinary",
      { bytes: Uint8Array.of(1), context: duplicateContext },
      { bytes: Uint8Array.of(2) },
    ],
  ] as const satisfies readonly (readonly [
    string,
    NativeCommitSubmission,
    NativeCommitSubmission,
  ])[]) {
    it(`fails closed for a duplicate ${label} admission`, async () => {
      const fixture = duplicateAdmissionFixture();
      const admissions: string[] = [];
      let terminalCallbacks = 0;
      const scheduler = new NativeSliceScheduler({
        session: fixture.session,
        maxDrain: 1,
        onEvents: () => undefined,
        onCommitAdmitted: (acknowledgement) => {
          admissions.push(acknowledgement.transaction);
        },
        reconcile: queuedReconcile([first, second]),
        onTerminalFailure: () => {
          terminalCallbacks += 1;
        },
      });

      await expect(scheduler.wake()).resolves.toMatchObject({ commitDrained: 1 });
      await expect(scheduler.wake()).rejects.toThrow(
        "native scheduler admission transaction collision for duplicate",
      );
      await expect(scheduler.disposeAsync()).rejects.toThrow(
        "native scheduler admission transaction collision for duplicate",
      );

      expect(admissions).toEqual(["duplicate"]);
      expect(terminalCallbacks).toBe(1);
      expect(fixture.committed).toEqual([Uint8Array.of(1), Uint8Array.of(2)]);
      expect(fixture.disposeCalls()).toBe(1);
    });
  }

  it("fails closed when recovery collides with a pending ordinary admission", async () => {
    const failure = new Error("native ordinary worker failed before recovery");
    const fixture = recoveryAdmissionCollisionFixture(failure);
    const admissions: string[] = [];
    let terminalCallbacks = 0;
    const scheduler = new NativeSliceScheduler({
      session: fixture.session,
      maxDrain: 1,
      onEvents: () => undefined,
      onCommitAdmitted: (acknowledgement) => {
        admissions.push(acknowledgement.transaction);
      },
      onCommitFailure: () => Uint8Array.of(3),
      onTerminalFailure: () => {
        terminalCallbacks += 1;
      },
      reconcile: queuedReconcile([Uint8Array.of(1), Uint8Array.of(2)]),
    });

    await expect(scheduler.wake()).resolves.toMatchObject({ commitDrained: 1, more: true });
    await expect(scheduler.wake()).resolves.toMatchObject({ commitDrained: 1, more: true });
    await expect(scheduler.wake()).rejects.toThrow(
      "native scheduler admission transaction collision for pending",
    );
    await expect(scheduler.disposeAsync()).rejects.toThrow(
      "native scheduler admission transaction collision for pending",
    );

    expect(admissions).toEqual(["pending", "failed"]);
    expect(terminalCallbacks).toBe(1);
    expect(fixture.committed).toEqual([Uint8Array.of(1), Uint8Array.of(2), Uint8Array.of(3)]);
    expect(fixture.disposeCalls()).toBe(1);
  });

  it("fails closed for a full-frame admission when native failure metadata omits its transaction", async () => {
    const failure = new Error("native full-frame worker failed without transaction metadata");
    const fixture = fullFrameFailureFixture(failure, null);
    let terminalCallbacks = 0;
    const scheduler = new NativeSliceScheduler({
      session: fixture.session,
      onTerminalFailure: () => {
        terminalCallbacks += 1;
      },
      reconcile: () => ({ bytes: Uint8Array.of(1), context: fixture.context }),
    });

    await expect(scheduler.wake()).resolves.toMatchObject({ more: true });
    await expect(scheduler.wake()).rejects.toBe(failure);
    await expect(scheduler.disposeAsync()).rejects.toBe(failure);

    expect(terminalCallbacks).toBe(1);
    expect(fixture.disposeCalls()).toBe(1);
  });

  it("fails closed when a full-frame failure names an unknown admission", async () => {
    const failure = new Error("native full-frame worker reported an unknown transaction");
    const fixture = fullFrameFailureFixture(failure, "foreign", "recovery");
    let failureCallbacks = 0;
    let terminalCallbacks = 0;
    const scheduler = new NativeSliceScheduler({
      session: fixture.session,
      onCommitFailure: () => {
        failureCallbacks += 1;
        return Uint8Array.of(9);
      },
      onTerminalFailure: () => {
        terminalCallbacks += 1;
      },
      reconcile: () => ({ bytes: Uint8Array.of(1), context: fixture.context }),
    });

    await expect(scheduler.wake()).resolves.toMatchObject({ more: true });
    await expect(scheduler.wake()).rejects.toBe(failure);
    await expect(scheduler.wake()).resolves.toMatchObject({ cancelled: true });
    await expect(scheduler.disposeAsync()).rejects.toBe(failure);

    expect(fixture.committed).toEqual([Uint8Array.of(1)]);
    expect(failureCallbacks).toBe(1);
    expect(terminalCallbacks).toBe(1);
    expect(fixture.disposeCalls()).toBe(1);
  });
});

function fullFrameFailureFixture(
  failure: Error,
  failedTransaction: string | null = "frame",
  recoveryTransaction = "frame",
): {
  readonly context: {
    readonly sessionGeneration: "1";
    readonly sceneRevision: "1";
    readonly rootEpoch: "1";
    readonly columns: 80;
    readonly rows: 24;
    readonly fullFrame: true;
  };
  readonly session: NativeSessionHandle;
  readonly committed: Uint8Array[];
  readonly disposeCalls: () => number;
} {
  const seed: NativeSemanticEvent = { kind: "commit", transaction: "seed", nodeCount: 0 };
  const context = {
    sessionGeneration: "1",
    sceneRevision: "1",
    rootEpoch: "1",
    columns: 80,
    rows: 24,
    fullFrame: true,
  } as const;
  const committed: Uint8Array[] = [];
  let phase = 0;
  let disposed = false;
  let disposeCount = 0;
  const session: NativeSessionHandle = {
    dispose: () => {
      disposeCount += 1;
      disposed = true;
    },
    close: () => {
      disposeCount += 1;
      disposed = true;
    },
    isDisposed: () => disposed,
    commit: (bytes) => {
      committed.push(new Uint8Array(bytes));
      return { accepted: true, transaction: recoveryTransaction, queued: 1, woke: true };
    },
    commitWithContext: (bytes) => {
      committed.push(new Uint8Array(bytes));
      phase = 1;
      return { accepted: true, transaction: "frame", queued: 1, woke: true };
    },
    drainEvents: (maximum) => {
      if (phase === 0) {
        phase = 1;
        return [seed].slice(0, maximum);
      }
      if (phase === 1) {
        phase = 2;
        throw failure;
      }
      return [];
    },
    failedCommitTransaction: () => failedTransaction,
    failedCommitRequiresRecovery: () => false,
    pendingEvents: () => (phase < 2 ? 1 : 0),
    pendingReadyEvents: () => (phase < 2 ? 1 : 0),
    feedInput: () => 0,
    drainInputEvents: () => new Uint8Array(),
    pendingInputEvents: () => 0,
    pendingReadyInputEvents: () => 0,
    resize: () => ({ columns: 80, rows: 24, sequence: "1", woke: false }),
    drainOutput: () => new Uint8Array(),
    pendingOutput: () => 0,
    lastFrameRevision: () => null,
    diagnostics: () => ({
      disposed,
      pendingEvents: phase < 2 ? 1 : 0,
      pendingInputEvents: 0,
      pendingOutputBytes: 0,
      wakeCount: 1,
      lastFrameRevision: null,
      frameWarnings: [],
    }),
    setWakeHandler: () => undefined,
    wakeCount: () => 1,
  };
  return {
    context,
    session,
    committed,
    disposeCalls: () => disposeCount,
  };
}

function fullFrameAdmissionFailureFixture(): ReturnType<typeof fullFrameFailureFixture> {
  const fixture = fullFrameFailureFixture(new Error("unused full-frame fixture failure"));
  const session: NativeSessionHandle = {
    ...fixture.session,
    commitWithContext: (_bytes, _context) => {
      return {
        accepted: false,
        transaction: "frame",
        queued: 0,
        woke: false,
      };
    },
  };
  return { ...fixture, session };
}

function concurrentAdmissionFailureFixture(failure: Error): {
  readonly context: {
    readonly sessionGeneration: "1";
    readonly sceneRevision: "1";
    readonly rootEpoch: "1";
    readonly columns: 80;
    readonly rows: 24;
    readonly fullFrame: true;
  };
  readonly session: NativeSessionHandle;
  readonly committed: Uint8Array[];
  readonly disposeCalls: () => number;
} {
  const events: readonly NativeSemanticEvent[] = [
    { kind: "commit", transaction: "frame-source", nodeCount: 0 },
    { kind: "commit", transaction: "ordinary-source", nodeCount: 0 },
  ];
  const context = {
    sessionGeneration: "1",
    sceneRevision: "1",
    rootEpoch: "1",
    columns: 80,
    rows: 24,
    fullFrame: true,
  } as const;
  const committed: Uint8Array[] = [];
  let cursor = 0;
  let failed = false;
  const pending = (): number => events.length - cursor + (failed ? 0 : 1);
  let disposed = false;
  let disposeCount = 0;
  const session: NativeSessionHandle = {
    dispose: () => {
      disposeCount += 1;
      disposed = true;
    },
    close: () => {
      disposeCount += 1;
      disposed = true;
    },
    isDisposed: () => disposed,
    commit: (bytes) => {
      committed.push(new Uint8Array(bytes));
      return {
        accepted: true,
        transaction: committed.length === 2 ? "ordinary" : "recovery",
        queued: 1,
        woke: true,
      };
    },
    commitWithContext: (bytes) => {
      committed.push(new Uint8Array(bytes));
      return { accepted: true, transaction: "frame", queued: 1, woke: true };
    },
    drainEvents: (maximum) => {
      if (cursor < events.length) {
        const batch = events.slice(cursor, cursor + maximum);
        cursor += batch.length;
        return batch;
      }
      if (!failed) {
        failed = true;
        throw failure;
      }
      return [];
    },
    failedCommitTransaction: () => "ordinary",
    failedCommitRequiresRecovery: () => false,
    pendingEvents: pending,
    pendingReadyEvents: pending,
    feedInput: () => 0,
    drainInputEvents: () => new Uint8Array(),
    pendingInputEvents: () => 0,
    pendingReadyInputEvents: () => 0,
    resize: () => ({ columns: 80, rows: 24, sequence: "1", woke: false }),
    drainOutput: () => new Uint8Array(),
    pendingOutput: () => 0,
    lastFrameRevision: () => null,
    diagnostics: () => ({
      disposed,
      pendingEvents: pending(),
      pendingInputEvents: 0,
      pendingOutputBytes: 0,
      wakeCount: 1,
      lastFrameRevision: null,
      frameWarnings: [],
    }),
    setWakeHandler: () => undefined,
    wakeCount: () => 1,
  };
  return {
    context,
    session,
    committed,
    disposeCalls: () => disposeCount,
  };
}

function duplicateAdmissionFixture(): {
  readonly session: NativeSessionHandle;
  readonly committed: Uint8Array[];
  readonly disposeCalls: () => number;
} {
  const events: readonly NativeSemanticEvent[] = [
    { kind: "commit", transaction: "source-1", nodeCount: 0 },
    { kind: "commit", transaction: "source-2", nodeCount: 0 },
  ];
  const committed: Uint8Array[] = [];
  let cursor = 0;
  let disposed = false;
  let disposeCount = 0;
  const acknowledgement = {
    accepted: true,
    transaction: "duplicate",
    queued: 1,
    woke: true,
  } as const;
  const session: NativeSessionHandle = {
    dispose: () => {
      disposeCount += 1;
      disposed = true;
    },
    close: () => {
      disposeCount += 1;
      disposed = true;
    },
    isDisposed: () => disposed,
    commit: (bytes) => {
      committed.push(new Uint8Array(bytes));
      return acknowledgement;
    },
    commitWithContext: (bytes) => {
      committed.push(new Uint8Array(bytes));
      return acknowledgement;
    },
    drainEvents: (maximum) => {
      const batch = events.slice(cursor, cursor + maximum);
      cursor += batch.length;
      return batch;
    },
    pendingEvents: () => events.length - cursor,
    pendingReadyEvents: () => events.length - cursor,
    feedInput: () => 0,
    drainInputEvents: () => new Uint8Array(),
    pendingInputEvents: () => 0,
    pendingReadyInputEvents: () => 0,
    resize: () => ({ columns: 80, rows: 24, sequence: "1", woke: false }),
    drainOutput: () => new Uint8Array(),
    pendingOutput: () => 0,
    lastFrameRevision: () => null,
    diagnostics: () => ({
      disposed,
      pendingEvents: events.length - cursor,
      pendingInputEvents: 0,
      pendingOutputBytes: 0,
      wakeCount: 1,
      lastFrameRevision: null,
      frameWarnings: [],
    }),
    setWakeHandler: () => undefined,
    wakeCount: () => 1,
  };
  return { session, committed, disposeCalls: () => disposeCount };
}

function recoveryAdmissionCollisionFixture(failure: Error): {
  readonly session: NativeSessionHandle;
  readonly committed: Uint8Array[];
  readonly disposeCalls: () => number;
} {
  const events: readonly NativeSemanticEvent[] = [
    { kind: "commit", transaction: "source-pending", nodeCount: 0 },
    { kind: "commit", transaction: "source-failed", nodeCount: 0 },
  ];
  const committed: Uint8Array[] = [];
  let cursor = 0;
  let failed = false;
  const pending = (): number => events.length - cursor + (failed ? 0 : 1);
  let disposed = false;
  let disposeCount = 0;
  const transactions = ["pending", "failed", "pending"] as const;
  const session: NativeSessionHandle = {
    dispose: () => {
      disposeCount += 1;
      disposed = true;
    },
    close: () => {
      disposeCount += 1;
      disposed = true;
    },
    isDisposed: () => disposed,
    commit: (bytes) => {
      committed.push(new Uint8Array(bytes));
      const transaction = transactions[committed.length - 1];
      if (transaction === undefined) throw new Error("unexpected extra commit");
      return { accepted: true, transaction, queued: 1, woke: true };
    },
    drainEvents: (maximum) => {
      if (cursor < events.length) {
        const batch = events.slice(cursor, cursor + maximum);
        cursor += batch.length;
        return batch;
      }
      if (!failed) {
        failed = true;
        throw failure;
      }
      return [];
    },
    pendingEvents: pending,
    pendingReadyEvents: pending,
    failedCommitTransaction: () => "failed",
    failedCommitRequiresRecovery: () => false,
    feedInput: () => 0,
    drainInputEvents: () => new Uint8Array(),
    pendingInputEvents: () => 0,
    pendingReadyInputEvents: () => 0,
    resize: () => ({ columns: 80, rows: 24, sequence: "1", woke: false }),
    drainOutput: () => new Uint8Array(),
    pendingOutput: () => 0,
    lastFrameRevision: () => null,
    diagnostics: () => ({
      disposed,
      pendingEvents: pending(),
      pendingInputEvents: 0,
      pendingOutputBytes: 0,
      wakeCount: 1,
      lastFrameRevision: null,
      frameWarnings: [],
    }),
    setWakeHandler: () => undefined,
    wakeCount: () => 1,
  };
  return { session, committed, disposeCalls: () => disposeCount };
}
