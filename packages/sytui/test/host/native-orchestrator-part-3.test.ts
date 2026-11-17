import { encodedKey, FakeSource, fakeSession } from "./native-orchestrator-fixtures.ts";
import { describe, expect, it, vi } from "vitest";

import {
  createNativeOrchestrator,
  type NativeOrchestratorReconcileReason,
} from "../../src/host/index.ts";

import { MAX_NATIVE_MUTATION_COMMIT_BYTES } from "../../src/host/native-recovery-snapshot.ts";
import {
  requireError,
  hostileObserverError,
  coercionTrackingThrownValue,
  messageTrackingThrownValue,
} from "./native-orchestrator-support.ts";

describe("native orchestrator", () => {
  it("queues a source reconciliation that races the native failure wake", async () => {
    const source = new FakeSource();
    const fixture = fakeSession({ appliedCommits: true, delayFirstCommit: true });
    const commits: Uint8Array[] = [];
    const reconcilerCalls: string[] = [];
    const orchestrator = createNativeOrchestrator({
      source,
      session: fixture.session,
      onCommitFailure: () => Object.freeze({ submission: Uint8Array.of(9), recoveryFor: "1" }),
      onCommitAcknowledged: () => undefined,
      reconciler: {
        reconcile: (reason) => {
          reconcilerCalls.push(reason.kind);
          const bytes = Uint8Array.of(reconcilerCalls.length);
          commits.push(bytes);
          return bytes;
        },
        dispose: () => undefined,
      },
    });

    await new Promise<void>((resolve) => setImmediate(resolve));
    fixture.setOutputRecoveryTransaction("1");
    fixture.setDrainErrorTransaction("1");
    source.emit(2n);
    fixture.releaseDelayedCommits();
    await orchestrator.flush();

    expect(reconcilerCalls).toEqual(["initial", "source"]);
    expect(fixture.commits).toEqual([Uint8Array.of(1), Uint8Array.of(9), Uint8Array.of(2)]);
    expect(commits).toEqual([Uint8Array.of(1), Uint8Array.of(2)]);
    expect(orchestrator.closed).toBe(false);
    await orchestrator.disposeAsync();
  });

  it("drops an oversized submission before native admission", async () => {
    const source = new FakeSource();
    const fixture = fakeSession({ appliedCommits: true, delayFirstCommit: true });
    const errors: unknown[] = [];
    const oversized = new Uint8Array(MAX_NATIVE_MUTATION_COMMIT_BYTES + 1);
    const reconcile = vi
      .fn<() => Uint8Array>()
      .mockReturnValueOnce(Uint8Array.of(1))
      .mockReturnValue(oversized);
    const orchestrator = createNativeOrchestrator({
      source,
      session: fixture.session,
      onError: (error) => {
        errors.push(error);
      },
      onCommitFailure: () => Uint8Array.of(9),
      reconciler: {
        reconcile,
        dispose: () => undefined,
      },
    });

    await new Promise<void>((resolve) => setImmediate(resolve));
    source.emit(2n);
    await new Promise<void>((resolve) => setImmediate(resolve));
    fixture.setDrainErrorTransaction("1");
    fixture.releaseDelayedCommits();
    await orchestrator.flush();

    expect(fixture.commits).toEqual([Uint8Array.of(1), Uint8Array.of(9)]);
    expect(errors).toHaveLength(1);
    expect(String(errors[0])).toContain("logical commit limit");
    expect(orchestrator.closed).toBe(false);
    await orchestrator.disposeAsync();
  });

  it("preserves a source reason when resize races a live recovery barrier", async () => {
    const source = new FakeSource();
    const fixture = fakeSession({ appliedCommits: true, delayFirstCommit: true });
    const reconcileReasons: string[] = [];
    let releaseSecond: ((value: Uint8Array) => void) | undefined;
    let secondStarted: (() => void) | undefined;
    const secondReconcileStarted = new Promise<void>((resolve) => {
      secondStarted = resolve;
    });
    const secondReconcile = new Promise<Uint8Array>((resolve) => {
      releaseSecond = resolve;
    });
    let orchestrator: ReturnType<typeof createNativeOrchestrator> | undefined;
    const reconciler = {
      reconcile: vi
        .fn<(reason: NativeOrchestratorReconcileReason) => Uint8Array | Promise<Uint8Array>>()
        .mockImplementationOnce((reason) => {
          reconcileReasons.push(reason.kind);
          return Uint8Array.of(reconcileReasons.length);
        })
        .mockImplementationOnce((reason) => {
          reconcileReasons.push(reason.kind);
          secondStarted?.();
          return secondReconcile;
        })
        .mockImplementation((reason) => {
          reconcileReasons.push(reason.kind);
          return Uint8Array.of(reconcileReasons.length);
        }),
      dispose: () => undefined,
    };
    orchestrator = createNativeOrchestrator({
      source,
      session: fixture.session,
      onCommitFailure: () => Object.freeze({ submission: Uint8Array.of(9), recoveryFor: "1" }),
      reconciler,
    });

    await new Promise<void>((resolve) => setImmediate(resolve));
    source.emit(2n);
    await secondReconcileStarted;
    fixture.setOutputRecoveryTransaction("1");
    fixture.setDrainErrorTransaction("1");
    orchestrator.resize(100, 30, "physical");
    fixture.enqueue({ kind: "commit", transaction: "stale", nodeCount: 0 });
    releaseSecond?.(Uint8Array.of(2));
    await orchestrator.flush();

    expect(reconcileReasons).toEqual(["initial", "source", "source"]);
    expect(fixture.commits).toEqual([
      Uint8Array.of(1),
      Uint8Array.of(9),
      Uint8Array.of(2),
      Uint8Array.of(3),
    ]);
    expect(fixture.resizes).toEqual([[100, 30]]);
    await orchestrator.disposeAsync();
  });

  it("fails closed when a replay resize acknowledgement rejects after mixed successors queue", async () => {
    const source = new FakeSource();
    const fixture = fakeSession({
      appliedCommits: true,
      delayFirstCommit: true,
      drainErrorTransaction: "1",
    });
    const reconcileReasons: string[] = [];
    const terminalFailures: unknown[] = [];
    const routedInput: number[] = [];
    let releaseSecond: ((value: Uint8Array) => void) | undefined;
    let secondStarted: (() => void) | undefined;
    const secondReconcileStarted = new Promise<void>((resolve) => {
      secondStarted = resolve;
    });
    const secondReconcile = new Promise<Uint8Array>((resolve) => {
      releaseSecond = resolve;
    });
    let resizeStarted: (() => void) | undefined;
    const resizeReplayStarted = new Promise<void>((resolve) => {
      resizeStarted = resolve;
    });
    let rejectResizeAcknowledgement: (() => void) | undefined;
    const resizeAcknowledgement = new Promise<never>((_resolve, reject) => {
      rejectResizeAcknowledgement = () => reject(new Error("replay resize acknowledgement failed"));
    });
    let orchestrator: ReturnType<typeof createNativeOrchestrator> | undefined;
    const reconciler = {
      reconcile: vi
        .fn<(reason: NativeOrchestratorReconcileReason) => Uint8Array | Promise<Uint8Array>>()
        .mockImplementationOnce((reason) => {
          reconcileReasons.push(reason.kind);
          return Uint8Array.of(1);
        })
        .mockImplementationOnce((reason) => {
          reconcileReasons.push(reason.kind);
          secondStarted?.();
          return secondReconcile;
        })
        .mockImplementation((reason) => {
          reconcileReasons.push(reason.kind);
          return Uint8Array.of(reconcileReasons.length);
        }),
      dispose: () => undefined,
    };
    orchestrator = createNativeOrchestrator({
      source,
      session: fixture.session,
      onCommitFailure: () => {
        fixture.enqueueInput(encodedKey(1n));
        orchestrator?.resize(100, 30, "physical");
        releaseSecond?.(Uint8Array.of(2));
        return Object.freeze({ submission: Uint8Array.of(9), recoveryFor: "1" });
      },
      onInput: (batch) => {
        routedInput.push(batch.events.length);
      },
      onResizeAcknowledged: async () => {
        resizeStarted?.();
        await resizeAcknowledgement;
      },
      onTerminalFailure: (error) => {
        terminalFailures.push(error);
      },
      reconciler,
    });

    await new Promise<void>((resolve) => setImmediate(resolve));
    source.emit(2n);
    await secondReconcileStarted;
    fixture.releaseDelayedCommits();
    await resizeReplayStarted;

    source.emit(3n);
    fixture.enqueueInput(encodedKey(2n));
    orchestrator.resize(120, 40, "physical");
    rejectResizeAcknowledgement?.();

    await expect(orchestrator.whenIdle()).rejects.toThrow("replay resize acknowledgement failed");
    await expect(orchestrator.flush()).rejects.toThrow("replay resize acknowledgement failed");
    await expect(orchestrator.disposeAsync()).rejects.toThrow(
      "replay resize acknowledgement failed",
    );

    expect(reconcileReasons).toEqual(["initial", "source"]);
    expect(fixture.commits).toEqual([Uint8Array.of(1), Uint8Array.of(9), Uint8Array.of(2)]);
    expect(routedInput).toEqual([]);
    expect(fixture.resizes).toEqual([[100, 30]]);
    expect(terminalFailures).toHaveLength(1);
    expect(fixture.disposeCalls()).toBe(1);
    expect(source.disposed).toBe(true);
  });

  it("fails closed when recovery-required output has no admitted recovery submission", async () => {
    const source = new FakeSource();
    const fixture = fakeSession({ appliedCommits: true, drainErrorTransaction: "1" });
    const errors: unknown[] = [];
    const terminalFailures: unknown[] = [];
    const orchestrator = createNativeOrchestrator({
      source,
      session: fixture.session,
      onCommitFailure: () => undefined,
      onTerminalFailure: (error) => {
        terminalFailures.push(error);
      },
      onCommitAcknowledged: () => undefined,
      onError: (error) => {
        errors.push(error);
      },
      reconciler: {
        reconcile: () => new Uint8Array([1]),
        dispose: () => undefined,
      },
    });

    await expect(orchestrator.flush()).rejects.toThrow("native output failed");
    await expect(orchestrator.whenIdle()).rejects.toThrow("native output failed");
    await expect(orchestrator.disposeAsync()).rejects.toThrow("native output failed");
    expect(orchestrator.closed).toBe(true);
    expect(fixture.session.isDisposed()).toBe(true);
    expect(errors.length).toBeGreaterThan(0);
    expect(terminalFailures).toEqual([expect.any(Error)]);
    expect(terminalFailures[0]).toMatchObject({ message: "native output failed" });
  });

  it("fails closed when a full-frame admission fails without recovery", async () => {
    const source = new FakeSource();
    const failure = new Error("native full-frame output failed");
    const fixture = fakeSession({
      appliedCommits: true,
      drainError: failure,
      drainErrorRequiresRecovery: false,
      drainErrorTransaction: "1",
    });
    const terminalFailures: unknown[] = [];
    const reconciler = {
      reconcile: () => ({
        bytes: Uint8Array.of(1),
        context: {
          sessionGeneration: "1",
          sceneRevision: "0",
          rootEpoch: "0",
          columns: 80,
          rows: 24,
          fullFrame: true,
        },
      }),
      dispose: () => undefined,
    };
    const orchestrator = createNativeOrchestrator({
      source,
      session: fixture.session,
      onTerminalFailure: (error) => {
        terminalFailures.push(error);
      },
      reconciler,
    });

    await expect(orchestrator.flush()).rejects.toBe(failure);
    await expect(orchestrator.whenIdle()).rejects.toBe(failure);
    await expect(orchestrator.flush()).rejects.toBe(failure);
    await Promise.allSettled([orchestrator.disposeAsync(), orchestrator.disposeAsync()]);

    expect(orchestrator.closed).toBe(true);
    expect(fixture.session.isDisposed()).toBe(true);
    expect(source.disposed).toBe(true);
    expect(terminalFailures).toEqual([failure]);
  });

  it("fails closed when a pending admission transaction is reused", async () => {
    const source = new FakeSource();
    const fixture = fakeSession({
      appliedCommits: true,
      transactionForCommit: () => "reused",
    });
    let releaseAcknowledgement: (() => void) | undefined;
    let acknowledgeStarted: (() => void) | undefined;
    const acknowledgementBlocked = new Promise<void>((resolve) => {
      releaseAcknowledgement = resolve;
    });
    const acknowledgementStarted = new Promise<void>((resolve) => {
      acknowledgeStarted = resolve;
    });
    const errors: unknown[] = [];
    const acknowledgedTransactions: string[] = [];
    let outputDrains = 0;
    const reconcile = vi.fn<() => Uint8Array>();
    reconcile.mockImplementation(() => new Uint8Array([reconcile.mock.calls.length]));
    const orchestrator = createNativeOrchestrator({
      source,
      session: fixture.session,
      beforeSessionDispose: () => {
        outputDrains += 1;
      },
      onError: (error) => {
        errors.push(error);
      },
      onCommitAcknowledged: async (_acknowledgement, _reason, applied) => {
        acknowledgedTransactions.push(applied.transaction);
        acknowledgeStarted?.();
        await acknowledgementBlocked;
      },
      reconciler: {
        reconcile,
        dispose: () => undefined,
      },
    });

    const initialFlush = orchestrator.flush();
    await acknowledgementStarted;
    source.emit(2n);
    await new Promise<void>((resolve) => setImmediate(resolve));

    expect(fixture.commits).toHaveLength(2);
    expect(orchestrator.closed).toBe(true);
    expect(errors).toHaveLength(1);
    expect(String(errors[0])).toContain("admission transaction collision");
    expect(acknowledgedTransactions).toEqual(["reused"]);

    releaseAcknowledgement?.();
    await expect(initialFlush).rejects.toThrow("admission transaction collision");
    expect(acknowledgedTransactions).toEqual(["reused"]);
    await orchestrator.disposeAsync();
    expect(fixture.session.pendingEvents()).toBe(0);
    expect(outputDrains).toBe(0);
  });

  it("fails closed when admission publication throws", async () => {
    const source = new FakeSource();
    const fixture = fakeSession({ appliedCommits: true });
    const errors: unknown[] = [];
    const terminalFailures: unknown[] = [];
    const publicationFailure = new Error("admission publication failed");
    let acknowledgements = 0;
    const orchestrator = createNativeOrchestrator({
      source,
      session: fixture.session,
      onError: (error) => {
        errors.push(error);
      },
      onCommitAdmitted: () => {
        throw publicationFailure;
      },
      onTerminalFailure: (error) => {
        terminalFailures.push(error);
      },
      onCommitAcknowledged: () => {
        acknowledgements += 1;
      },
      reconciler: {
        reconcile: () => new Uint8Array([1]),
        dispose: () => undefined,
      },
    });

    await expect(orchestrator.flush()).rejects.toThrow("admission observer failed");

    expect(fixture.commits).toHaveLength(1);
    expect(orchestrator.closed).toBe(true);
    expect(fixture.session.isDisposed()).toBe(true);
    expect(errors).toHaveLength(1);
    expect(String(errors[0])).toContain("admission observer failed");
    expect(terminalFailures).toHaveLength(1);
    expect(terminalFailures[0]).toMatchObject({
      cause: publicationFailure,
      message: "native commit admission observer failed: <unprintable thrown value>",
      name: "NativeCommitAdmissionObserverError",
    });
    expect(errors[0]).toBe(terminalFailures[0]);
    expect(orchestrator.lastError).toBe(terminalFailures[0]);
    expect(acknowledgements).toBe(0);
    expect(fixture.session.pendingEvents()).toBe(0);
  });

  it("wraps a hostile observer error without losing its cause", async () => {
    const source = new FakeSource();
    const fixture = fakeSession();
    const thrown = hostileObserverError();
    const terminalFailures: unknown[] = [];
    const orchestrator = createNativeOrchestrator({
      source,
      session: fixture.session,
      onCommitAdmitted: () => {
        throw thrown;
      },
      onTerminalFailure: (error) => {
        terminalFailures.push(error);
      },
      reconciler: {
        reconcile: () => Uint8Array.of(1),
        dispose: () => undefined,
      },
    });

    const failure = await orchestrator.flush().catch((error: unknown) => error);

    const failureError = requireError(failure);
    expect(failureError.name).toBe("NativeCommitAdmissionObserverError");
    expect(failureError.message).toBe(
      "native commit admission observer failed: <unprintable thrown value>",
    );
    expect(failureError.cause).toBe(thrown);
    expect(terminalFailures).toHaveLength(1);
    expect(terminalFailures[0]).toBe(failure);
    expect(fixture.session.isDisposed()).toBe(true);
    await expect(orchestrator.disposeAsync()).resolves.toBeUndefined();
  });

  it("schedules fatal disposal without coercing an arbitrary observer value", async () => {
    const source = new FakeSource();
    const fixture = fakeSession();
    const hostile = coercionTrackingThrownValue();
    const terminalFailures: unknown[] = [];
    const orchestrator = createNativeOrchestrator({
      source,
      session: fixture.session,
      onCommitAdmitted: () => {
        throw hostile.thrown;
      },
      onTerminalFailure: (error) => {
        terminalFailures.push(error);
      },
      reconciler: {
        reconcile: () => Uint8Array.of(1),
        dispose: () => undefined,
      },
    });

    const failure = await orchestrator.flush().catch((error: unknown) => error);
    const failureError = requireError(failure);

    expect(failureError.name).toBe("NativeCommitAdmissionObserverError");
    expect(failureError.cause).toBe(hostile.thrown);
    expect(failureError.message).toBe(
      "native commit admission observer failed: <unprintable thrown value>",
    );
    expect(hostile.attempts()).toBe(0);
    expect(terminalFailures).toEqual([failure]);
    expect(fixture.session.isDisposed()).toBe(true);
    expect(fixture.disposeCalls()).toBe(1);
    await expect(orchestrator.flush()).rejects.toBe(failure);
    await expect(orchestrator.whenIdle()).rejects.toBe(failure);
    orchestrator.dispose();
    await expect(orchestrator.disposeAsync()).resolves.toBeUndefined();
    expect(terminalFailures).toHaveLength(1);
    expect(fixture.disposeCalls()).toBe(1);
  });

  it("fails closed once when acknowledgement observes a throwing proxy", async () => {
    const source = new FakeSource();
    const fixture = fakeSession({ appliedCommits: true });
    const thrown = messageTrackingThrownValue();
    const terminalFailures: unknown[] = [];
    const orchestrator = createNativeOrchestrator({
      source,
      session: fixture.session,
      onCommitAcknowledged: () => {
        throw thrown.thrown;
      },
      onTerminalFailure: (error) => {
        terminalFailures.push(error);
      },
      reconciler: {
        reconcile: () => Uint8Array.of(1),
        dispose: () => undefined,
      },
    });

    const failure = await orchestrator.flush().catch((error: unknown) => error);
    const failureError = requireError(failure);

    expect(failureError.name).toBe("NativeCommitAdmissionObserverError");
    expect(failureError.message).toBe(
      "native commit admission observer failed: <unprintable thrown value>",
    );
    expect(failureError.cause).toBe(thrown.thrown);
    expect(thrown.attempts()).toBe(0);
    expect(terminalFailures).toEqual([failure]);
    expect(fixture.disposeCalls()).toBe(1);

    await expect(orchestrator.flush()).rejects.toBe(failure);
    await expect(orchestrator.whenIdle()).rejects.toBe(failure);
    orchestrator.dispose();
    await expect(orchestrator.disposeAsync()).rejects.toThrow("admission observer failed");

    expect(terminalFailures).toHaveLength(1);
    expect(fixture.disposeCalls()).toBe(1);
  });

  it("discards output when acknowledgement fails during ordinary disposal", async () => {
    const source = new FakeSource();
    const fixture = fakeSession({ appliedCommits: true });
    const errors: unknown[] = [];
    const beforeSessionDispose = vi.fn<() => void>();
    const reconcilerDispose = vi.fn<() => void>();
    let acknowledgeStarted: (() => void) | undefined;
    let failAcknowledgement: (() => void) | undefined;
    const acknowledgementStarted = new Promise<void>((resolve) => {
      acknowledgeStarted = resolve;
    });
    const acknowledgementBlocked = new Promise<never>((_resolve, reject) => {
      failAcknowledgement = () => reject(new Error("acknowledgement callback failed"));
    });
    const orchestrator = createNativeOrchestrator({
      source,
      session: fixture.session,
      beforeSessionDispose,
      onError: (error) => {
        errors.push(error);
      },
      onCommitAcknowledged: async () => {
        acknowledgeStarted?.();
        await acknowledgementBlocked;
      },
      reconciler: {
        reconcile: () => new Uint8Array([1]),
        dispose: reconcilerDispose,
      },
    });

    const flushing = orchestrator.flush();
    await acknowledgementStarted;
    orchestrator.dispose();
    failAcknowledgement?.();

    await expect(flushing).rejects.toThrow("native commit admission observer failed");
    await expect(orchestrator.disposeAsync()).rejects.toThrow(
      "native commit admission observer failed",
    );

    expect(beforeSessionDispose).not.toHaveBeenCalled();
    expect(
      errors.some((error) => String(error).includes("native commit admission observer failed")),
    ).toBe(true);
    expect(orchestrator.closed).toBe(true);
    expect(source.disposed).toBe(true);
    expect(reconcilerDispose).toHaveBeenCalledTimes(1);
    expect(fixture.session.isDisposed()).toBe(true);
    expect(fixture.session.pendingEvents()).toBe(0);
    expect(fixture.session.pendingInputEvents()).toBe(0);
  });

  it("isolates reconciliation errors and continues on the next source revision", async () => {
    const source = new FakeSource();
    const fixture = fakeSession();
    const errors: unknown[] = [];
    const reconcile = vi.fn<(reason: NativeOrchestratorReconcileReason) => Uint8Array>(
      (_reason) => new Uint8Array([2]),
    );
    reconcile.mockImplementationOnce(() => {
      throw new Error("render failed");
    });
    const orchestrator = createNativeOrchestrator({
      source,
      session: fixture.session,
      onError: (error) => {
        errors.push(error);
      },
      reconciler: {
        reconcile,
        dispose: () => undefined,
      },
    });

    await orchestrator.flush();
    source.emit(2n);
    await orchestrator.flush();

    expect(errors).toHaveLength(1);
    expect(fixture.commits).toEqual([new Uint8Array([2])]);
    orchestrator.dispose();
  });
});
