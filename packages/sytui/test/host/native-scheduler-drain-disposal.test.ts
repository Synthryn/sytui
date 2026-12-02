import { describe, expect, it } from "vitest";
import {
  NativeSliceScheduler,
  type NativeSemanticEvent,
  type NativeSessionHandle,
} from "../../src/host/index.ts";
import { at } from "../../src/runtime/indexed.ts";
import {
  fakeSession,
  failingDisposalSession,
  requireAggregateError,
  duplicateContext,
  queuedReconcile,
  fullFrameFailureFixture,
  fullFrameAdmissionFailureFixture,
  concurrentAdmissionFailureFixture,
  recoveryAdmissionCollisionFixture,
  recoveryFailureSession,
} from "./native-scheduler-support.ts";

describe("native slice scheduler", () => {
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
        return at(pendingResponses, pendingCalls - 1)();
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
      drainEvents: () => at(drainSteps, drainStep++)(),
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

  it("keeps running when a newer commit superseded a full frame", async () => {
    const stale = new Error(
      "SYTUI_NAPI_INVALID_STATE: native commit is stale after a newer commit was applied; submit a new commit",
    );
    const fixture = fullFrameFailureFixture(stale);
    const failures: unknown[] = [];
    let terminalCallbacks = 0;
    const scheduler = new NativeSliceScheduler({
      session: fixture.session,
      onCommitFailure: (_transaction, recoveryRequired, error) => {
        failures.push([recoveryRequired, error]);
      },
      onTerminalFailure: () => {
        terminalCallbacks += 1;
      },
      reconcile: () => ({ bytes: Uint8Array.of(1), context: fixture.context }),
    });

    await expect(scheduler.wake()).resolves.toMatchObject({ more: true });
    await expect(scheduler.wake()).resolves.toMatchObject({ more: false, failures: 0, drained: 0 });
    await scheduler.disposeAsync();

    expect(failures).toEqual([[false, stale]]);
    expect(terminalCallbacks).toBe(0);
    expect(fixture.disposeCalls()).toBe(1);
  });

  const staleMessage =
    "SYTUI_NAPI_INVALID_STATE: native commit is stale after a newer commit was applied; submit a new commit";

  /** A recovery commit "2" is in flight for failed "1"; the next drain drops `staleTransaction`. */
  function staleWhileRecoveringFixture(staleTransaction: string) {
    const output = new Error("native output write failed");
    const stale = new Error(staleMessage);
    const fixture = recoveryFailureSession(output);
    let drains = 0;
    let failed: string | null = null;
    let requiresRecovery = false;
    const session: NativeSessionHandle = {
      ...fixture.session,
      drainEvents: () => {
        drains += 1;
        if (drains === 1) {
          failed = "1";
          requiresRecovery = true;
          throw output;
        }
        if (drains === 2) {
          failed = staleTransaction;
          // Native flags a dropped recovery replay as a recovery commit.
          requiresRecovery = staleTransaction === "2";
          throw stale;
        }
        return [];
      },
      failedCommitTransaction: () => failed,
      failedCommitRequiresRecovery: () => requiresRecovery,
      pendingEvents: () => (drains < 2 ? 1 : 0),
      pendingReadyEvents: () => (drains < 2 ? 1 : 0),
    };
    return { session, stale, output, disposed: fixture.disposed };
  }

  it.each([
    ["the recovery replay itself", "2"],
    ["an unrelated commit dropped during recovery", "3"],
  ])("keeps running when %s is dropped as stale", async (_name, staleTransaction) => {
    const fixture = staleWhileRecoveringFixture(staleTransaction);
    const failures: unknown[] = [];
    let terminalCallbacks = 0;
    // Only the first failure (the original output) is answered with a recovery replay.
    const answers = [{ submission: Uint8Array.of(9), recoveryFor: "1" }, undefined];
    const scheduler = new NativeSliceScheduler({
      session: fixture.session,
      onCommitFailure: (_transaction, recoveryRequired, error) => {
        failures.push([recoveryRequired, error]);
        return answers.shift();
      },
      onTerminalFailure: () => {
        terminalCallbacks += 1;
      },
    });

    await scheduler.wake();
    await scheduler.wake();
    await scheduler.disposeAsync();

    expect(failures).toEqual([
      [true, fixture.output],
      [false, fixture.stale],
    ]);
    expect(terminalCallbacks).toBe(0);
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
      reconcile: () => at(submissions, submissionIndex++),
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
