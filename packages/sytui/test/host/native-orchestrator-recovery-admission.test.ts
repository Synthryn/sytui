import { omitUndefinedFor } from "../../src/runtime/optional.ts";
import { encodedKey, FakeSource, fakeSession, target } from "./native-orchestrator-fixtures.ts";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  createNativeOrchestrator,
  type NativeOrchestratorReconcileReason,
  NativeCallbackRegistry,
  type NativeSessionHandle,
} from "../../src/host/index.ts";
import { loadNativeBinding } from "../../src/host/native-loader.ts";
import type { NativeCommitSubmission } from "../../src/host/native.ts";

import {
  outputDesynchronizedRejection,
  admissionLabel,
  failureLabel,
  committedSubmissionBytes,
  requiredSubmissionBytes,
} from "./native-orchestrator-support.ts";

/** Refuses the first resize, as native does until a failed write is repaired, and notes each one. */
function refusedOnce(
  session: NativeSessionHandle,
  offered: number[],
  onRefusal: () => void = () => undefined,
): NativeSessionHandle["resize"] {
  return (columns, rows) => {
    offered.push(columns);
    if (offered.length > 1) return session.resize(columns, rows);
    onRefusal();
    throw new Error(outputDesynchronizedRejection);
  };
}

describe("native orchestrator", () => {
  afterEach(() => vi.useRealTimers());

  it("routes callback input through the native slice and resizes once", async () => {
    const source = new FakeSource();
    const fixture = fakeSession();
    const reasons: string[] = [];
    const scheduled: Array<() => void> = [];
    const registry = new NativeCallbackRegistry({
      scheduleMacrotask: (task) => scheduled.push(task),
    });
    const registration = registry.register(target, () => source.emit(3n));
    const orchestrator = createNativeOrchestrator({
      source,
      session: fixture.session,
      callbackRegistry: registry,
      columns: 80,
      rows: 24,
      reconciler: {
        reconcile: (reason) => {
          reasons.push(reason.kind);
          return new Uint8Array([reasons.length]);
        },
        dispose: () => undefined,
      },
    });

    await orchestrator.flush();
    fixture.enqueueInput(encodedKey(registration.token));
    await orchestrator.wake();
    await orchestrator.whenIdle();
    scheduled.shift()?.();
    await new Promise<void>((resolve) => setImmediate(resolve));
    await orchestrator.flush();
    await orchestrator.whenIdle();

    expect(reasons).toEqual(["initial", "source"]);
    expect(fixture.commits).toHaveLength(2);
    expect(fixture.resizes).toEqual([[80, 24]]);
    orchestrator.dispose();
  });

  it("does not commit after disposal while reconciliation is pending", async () => {
    const source = new FakeSource();
    const fixture = fakeSession();
    const controller = new AbortController();
    const blocked = Promise.withResolvers<Uint8Array>();
    const orchestrator = createNativeOrchestrator({
      source,
      session: fixture.session,
      signal: controller.signal,
      reconciler: {
        reconcile: () => blocked.promise,
        dispose: () => undefined,
      },
    });

    const idle = orchestrator.flush();
    await Promise.resolve();
    controller.abort();
    blocked.resolve(new Uint8Array([9]));
    await idle;

    expect(fixture.commits).toHaveLength(0);
    expect(fixture.session.isDisposed()).toBe(true);
  });

  it("drops a reconciled commit invalidated before native admission", async () => {
    const source = new FakeSource();
    const fixture = fakeSession();
    let invalidated = true;
    const submission = Uint8Array.of(7);
    const shouldAdmit = vi.fn<() => boolean>(() => !invalidated);
    const orchestrator = createNativeOrchestrator({
      source,
      session: fixture.session,
      shouldAdmitCommit: shouldAdmit,
      reconciler: {
        reconcile: () => submission,
        dispose: () => undefined,
      },
    });

    await orchestrator.flush();
    expect(fixture.commits).toHaveLength(0);

    invalidated = false;
    source.emit(2n);
    await orchestrator.flush();
    expect(shouldAdmit).toHaveBeenCalledTimes(2);
    expect(fixture.commits).toEqual([Uint8Array.of(7)]);
    orchestrator.dispose();
  });

  it("canonicalizes a reconciled submission before admission and native commit", async () => {
    const source = new FakeSource();
    const fixture = fakeSession();
    const original = {
      bytes: Uint8Array.of(7),
      context: {
        sessionGeneration: "session-before",
        sceneRevision: "scene-before",
        rootEpoch: "root-before",
        columns: 80,
        rows: 24,
      },
    };
    let admittedBytes: Uint8Array | undefined;
    let committedBytes: Uint8Array | undefined;
    let retainedBytes: Uint8Array | undefined;
    const shouldAdmit = vi.fn<(submission: NativeCommitSubmission | Uint8Array) => boolean>(
      (submission) => {
        admittedBytes = committedSubmissionBytes(submission);
        admittedBytes[0] = 9;
        original.bytes[0] = 9;
        original.context.sceneRevision = "scene-after";
        return true;
      },
    );
    const orchestrator = createNativeOrchestrator({
      source,
      session: {
        ...fixture.session,
        commit: (bytes) => {
          committedBytes = bytes;
          const acknowledgement = fixture.session.commit(bytes);
          bytes[0] = 8;
          return acknowledgement;
        },
        commitWithContext: (bytes, _context) => {
          committedBytes = bytes;
          const acknowledgement = fixture.session.commit(bytes);
          bytes[0] = 8;
          return acknowledgement;
        },
      },
      shouldAdmitCommit: shouldAdmit,
      onCommitAdmitted: (_acknowledgement, submission) => {
        retainedBytes = requiredSubmissionBytes(submission);
      },
      reconciler: {
        reconcile: () => original,
        dispose: () => undefined,
      },
    });

    await orchestrator.flush();

    expect(shouldAdmit).toHaveBeenCalledTimes(1);
    expect(admittedBytes).not.toBe(committedBytes);
    expect(admittedBytes).toEqual(Uint8Array.of(9));
    expect(committedBytes).toEqual(Uint8Array.of(8));
    expect(retainedBytes).toEqual(Uint8Array.of(7));
    expect(fixture.commits).toEqual([Uint8Array.of(7)]);
    await orchestrator.disposeAsync();
  });

  it("rejects an accessor-backed reconciled submission before predicate or native commit", async () => {
    const source = new FakeSource();
    const fixture = fakeSession();
    const context = {
      sessionGeneration: "session",
      sceneRevision: "scene",
      rootEpoch: "root",
      columns: 80,
      rows: 24,
    };
    Object.defineProperty(context, "sceneRevision", {
      configurable: true,
      enumerable: true,
      get: () => "unexpected",
    });
    const shouldAdmit = vi.fn<() => boolean>(() => true);
    const errors: unknown[] = [];
    const orchestrator = createNativeOrchestrator({
      source,
      session: fixture.session,
      shouldAdmitCommit: shouldAdmit,
      onError: (error) => {
        errors.push(error);
      },
      reconciler: {
        reconcile: () => ({ bytes: Uint8Array.of(1), context }),
        dispose: () => undefined,
      },
    });

    await orchestrator.flush();

    expect(shouldAdmit).not.toHaveBeenCalled();
    expect(fixture.commits).toHaveLength(0);
    expect(errors).toHaveLength(1);
    await orchestrator.disposeAsync();
  });

  it.each([
    {
      label: "malformed thrown value",
      thrown: Object.assign(new Error("malformed native commit failure"), { malformed: true }),
      expected: "malformed native commit failure",
    },
    {
      label: "unrelated native failure",
      thrown: new Error("unrelated native commit failure"),
      expected: "unrelated native commit failure",
    },
  ] as const)("fails closed without replay for a $label", async ({ thrown, expected }) => {
    const source = new FakeSource();
    const fixture = fakeSession();
    const terminalFailures: unknown[] = [];
    let commitAttempts = 0;
    const session: NativeSessionHandle = {
      ...fixture.session,
      commit: () => {
        commitAttempts += 1;
        throw thrown;
      },
    };
    const orchestrator = createNativeOrchestrator({
      source,
      session,
      onTerminalFailure: (error) => {
        terminalFailures.push(error);
      },
      reconciler: {
        reconcile: () => Uint8Array.of(1),
        dispose: () => undefined,
      },
    });

    await expect(orchestrator.flush()).rejects.toThrow(expected);
    await expect(orchestrator.disposeAsync()).resolves.toBeUndefined();

    expect(commitAttempts).toBe(1);
    expect(orchestrator.closed).toBe(true);
    expect(terminalFailures).toHaveLength(1);
    expect(fixture.disposeCalls()).toBe(1);
    expect(source.disposed).toBe(true);
  });

  it("does not replay an unrelated commit exception when output recovery is live", async () => {
    const source = new FakeSource();
    const fixture = fakeSession();
    const terminalFailures: unknown[] = [];
    let commitAttempts = 0;
    const session: NativeSessionHandle = {
      ...fixture.session,
      commit: () => {
        commitAttempts += 1;
        fixture.setOutputRecoveryTransaction("failed");
        throw new Error("unrelated commit exception");
      },
    };
    const orchestrator = createNativeOrchestrator({
      source,
      session,
      onTerminalFailure: (error) => {
        terminalFailures.push(error);
      },
      reconciler: {
        reconcile: () => Uint8Array.of(1),
        dispose: () => undefined,
      },
    });

    await expect(orchestrator.flush()).rejects.toThrow("unrelated commit exception");
    await expect(orchestrator.disposeAsync()).resolves.toBeUndefined();

    expect(commitAttempts).toBe(1);
    expect(orchestrator.closed).toBe(true);
    expect(terminalFailures).toHaveLength(1);
    expect(fixture.disposeCalls()).toBe(1);
    expect(source.disposed).toBe(true);
  });

  it("queues only the exact pre-admission desynchronization rejection with live recovery", async () => {
    const source = new FakeSource();
    const fixture = fakeSession();
    const terminalFailures: unknown[] = [];
    let commitAttempts = 0;
    const session: NativeSessionHandle = {
      ...fixture.session,
      commit: () => {
        commitAttempts += 1;
        fixture.setOutputRecoveryTransaction("failed");
        throw new Error(outputDesynchronizedRejection);
      },
    };
    const orchestrator = createNativeOrchestrator({
      source,
      session,
      onTerminalFailure: (error) => {
        terminalFailures.push(error);
      },
      reconciler: {
        reconcile: () => Uint8Array.of(1),
        dispose: () => undefined,
      },
    });

    await new Promise<void>((resolve) => setImmediate(resolve));

    expect(commitAttempts).toBe(1);
    expect(orchestrator.closed).toBe(false);
    expect(orchestrator.pending).toBe(true);
    expect(terminalFailures).toHaveLength(0);

    await expect(orchestrator.disposeAsync()).resolves.toBeUndefined();
    expect(fixture.disposeCalls()).toBe(1);
  });

  it("keeps input that a failed write hides between its count and its drain", async () => {
    const fixture = fakeSession();
    const refused = vi.fn<(maximum: number) => Uint8Array>((maximum) =>
      fixture.session.drainInputEvents(maximum),
    );
    refused.mockImplementationOnce(() => {
      throw new Error(outputDesynchronizedRejection);
    });
    const terminalFailures: unknown[] = [];
    const routed: number[] = [];
    const orchestrator = createNativeOrchestrator({
      source: new FakeSource(),
      session: { ...fixture.session, drainInputEvents: refused },
      onInput: (batch) => {
        routed.push(batch.events.length);
      },
      onTerminalFailure: (error) => {
        terminalFailures.push(error);
      },
      reconciler: { reconcile: () => Uint8Array.of(1), dispose: () => undefined },
    });
    await orchestrator.flush();

    fixture.enqueueInput(encodedKey(1n));
    await vi.waitFor(() => expect(routed).toEqual([1]));
    expect(refused).toHaveBeenCalledTimes(2);
    expect(terminalFailures).toEqual([]);
    expect(orchestrator.lastError).toBeNull();
    await orchestrator.disposeAsync();
  });

  it("does not report a resize that still waits for room when the app closes", async () => {
    const fixture = fakeSession();
    const errors: unknown[] = [];
    const offered = Promise.withResolvers<void>();
    const orchestrator = createNativeOrchestrator({
      source: new FakeSource(),
      session: {
        ...fixture.session,
        resize: () => {
          offered.resolve();
          throw new Error(`SYTUI_NAPI_INVALID_STATE: ${loadNativeBinding().messages.queueFull}`);
        },
      },
      columns: 100,
      rows: 30,
      onError: (error) => {
        errors.push(error);
      },
      reconciler: { reconcile: () => Uint8Array.of(1), dispose: () => undefined },
    });
    const flushed = orchestrator.flush();
    await offered.promise;
    await orchestrator.disposeAsync();
    await flushed;

    expect(errors).toEqual([]);
    expect(orchestrator.lastError).toBeNull();
  });

  it("offers a resize again when another write fails as it is replayed", async () => {
    const fixture = fakeSession({ appliedCommits: true, drainErrorTransaction: "1" });
    const offered: number[] = [];
    const terminalFailures: unknown[] = [];
    const orchestrator = createNativeOrchestrator({
      source: new FakeSource(),
      session: {
        ...fixture.session,
        resize: refusedOnce(fixture.session, offered),
      },
      onCommitFailure: () => Object.freeze({ submission: Uint8Array.of(9), recoveryFor: "1" }),
      onTerminalFailure: (error) => {
        terminalFailures.push(error);
      },
      reconciler: { reconcile: () => Uint8Array.of(1), dispose: () => undefined },
    });
    orchestrator.resize(100, 30);

    await orchestrator.flush();
    await orchestrator.whenIdle();

    expect(offered).toEqual([100, 100]);
    expect(fixture.resizes).toEqual([[100, 30]]);
    expect(terminalFailures).toEqual([]);
    await orchestrator.disposeAsync();
  });

  it("offers a resize again after the recovery that refused it", async () => {
    const fixture = fakeSession({ appliedCommits: true });
    const offered: number[] = [];
    const terminalFailures: unknown[] = [];
    const orchestrator = createNativeOrchestrator({
      source: new FakeSource(),
      session: {
        ...fixture.session,
        resize: refusedOnce(fixture.session, offered, () => {
          fixture.setOutputRecoveryTransaction("1");
          fixture.setDrainErrorTransaction("1");
          fixture.enqueue({ kind: "commit", transaction: "stale", nodeCount: 0 });
        }),
      },
      columns: 100,
      rows: 30,
      onCommitFailure: () => Object.freeze({ submission: Uint8Array.of(9), recoveryFor: "1" }),
      onTerminalFailure: (error) => {
        terminalFailures.push(error);
      },
      reconciler: { reconcile: () => Uint8Array.of(1), dispose: () => undefined },
    });

    await orchestrator.flush();
    await orchestrator.whenIdle();

    expect(offered).toEqual([100, 100]);
    expect(fixture.resizes).toEqual([[100, 30]]);
    expect(fixture.commits).toContainEqual(Uint8Array.of(9));
    expect(terminalFailures).toEqual([]);
    await orchestrator.disposeAsync();
  });

  it("fails closed without replay when a context-bearing commit has no native context boundary", async () => {
    const source = new FakeSource();
    const fixture = fakeSession();
    const terminalFailures: unknown[] = [];
    const session = omitUndefinedFor<NativeSessionHandle>({
      ...fixture.session,
      commitWithContext: undefined,
    });
    const orchestrator = createNativeOrchestrator({
      source,
      session,
      onTerminalFailure: (error) => {
        terminalFailures.push(error);
      },
      reconciler: {
        reconcile: () => ({
          bytes: Uint8Array.of(1),
          context: {
            sessionGeneration: "1",
            sceneRevision: "0",
            rootEpoch: "0",
            columns: 80,
            rows: 24,
          },
        }),
        dispose: () => undefined,
      },
    });

    await expect(orchestrator.flush()).rejects.toThrow(
      "native session cannot admit a context-bearing commit",
    );
    await expect(orchestrator.disposeAsync()).resolves.toBeUndefined();

    expect(fixture.commits).toHaveLength(0);
    expect(orchestrator.closed).toBe(true);
    expect(terminalFailures).toHaveLength(1);
    expect(fixture.disposeCalls()).toBe(1);
    expect(source.disposed).toBe(true);
  });

  it("fails closed when drains never free applied-commit admission capacity", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "performance"] });
    const source = new FakeSource();
    const fixture = fakeSession({ appliedCommits: true });
    const acknowledgementStarted = Promise.withResolvers<void>();
    const acknowledgementBlocked = Promise.withResolvers<void>();
    const errors: unknown[] = [];
    let acknowledgements = 0;
    const reconcile = vi.fn<() => Uint8Array>();
    reconcile.mockImplementation(() => new Uint8Array([reconcile.mock.calls.length]));
    const orchestrator = createNativeOrchestrator({
      source,
      session: fixture.session,
      maxPending: 1,
      onError: (error) => {
        errors.push(error);
      },
      onCommitAcknowledged: async () => {
        acknowledgements += 1;
        acknowledgementStarted.resolve();
        await acknowledgementBlocked.promise;
      },
      reconciler: {
        reconcile,
        dispose: () => undefined,
      },
    });

    const initialFlush = orchestrator.flush();
    await acknowledgementStarted.promise;
    source.emit(2n);
    await new Promise<void>((resolve) => setImmediate(resolve));

    // The second commit waits for room rather than failing the app outright.
    expect(fixture.commits).toHaveLength(1);
    expect(orchestrator.closed).toBe(false);

    await vi.advanceTimersByTimeAsync(11_000);
    vi.useRealTimers();
    expect(fixture.commits).toHaveLength(1);
    expect(orchestrator.closed).toBe(true);
    expect(errors).toHaveLength(1);
    expect(String(errors[0])).toContain("admission capacity exhausted");

    acknowledgementBlocked.resolve();
    await expect(initialFlush).rejects.toThrow("admission capacity exhausted");
    expect(acknowledgements).toBe(1);
    await orchestrator.disposeAsync();
  });

  it("settles a failed native admission before admitting later work", async () => {
    const source = new FakeSource();
    const fixture = fakeSession({ appliedCommits: true, drainErrorTransaction: "1" });
    const errors: unknown[] = [];
    const admissions: Array<readonly [string, string | undefined]> = [];
    const orchestrator = createNativeOrchestrator({
      source,
      session: fixture.session,
      maxPending: 1,
      onCommitAdmitted: (acknowledgement, _submission, recoveryFor) => {
        admissions.push([acknowledgement.transaction, recoveryFor]);
      },
      onError: (error) => {
        errors.push(error);
      },
      onCommitFailure: () => Uint8Array.of(9),
      onCommitAcknowledged: () => undefined,
      reconciler: {
        reconcile: () => new Uint8Array([1]),
        dispose: () => undefined,
      },
    });

    await orchestrator.flush();
    expect(fixture.commits).toEqual([Uint8Array.of(1), Uint8Array.of(9)]);
    expect(admissions).toEqual([
      ["1", undefined],
      ["2", "1"],
    ]);
    expect(orchestrator.closed).toBe(false);

    source.emit(2n);
    await new Promise<void>((resolve) => setImmediate(resolve));
    await orchestrator.flush();

    expect(fixture.commits).toHaveLength(3);
    expect(orchestrator.closed).toBe(false);
    expect(errors).toHaveLength(0);
    await orchestrator.disposeAsync();
  });

  it("holds reconciliation, input, and resize behind an applied recovery witness", async () => {
    const source = new FakeSource();
    const fixture = fakeSession({
      appliedCommits: true,
      drainErrorTransaction: "1",
    });
    const timeline: string[] = [];
    const reconcileReasons: string[] = [];
    const appliedReasons: string[] = [];
    const routedInput: number[] = [];
    const resize = fixture.session.resize.bind(fixture.session);
    vi.spyOn(fixture.session, "resize").mockImplementation((columns, rows) => {
      timeline.push("resize");
      return resize(columns, rows);
    });
    const orchestrator = createNativeOrchestrator({
      source,
      session: fixture.session,
      onCommitAdmitted: (acknowledgement, _submission, recoveryFor) => {
        timeline.push(admissionLabel(acknowledgement, recoveryFor));
      },
      onCommitFailure: (_transaction, _recoveryRequired, error) => {
        timeline.push(`failure:${failureLabel(error)}`);
        source.emit(2n);
        fixture.enqueueInput(encodedKey(1n));
        orchestrator.resize(100, 30);
        return Object.freeze({ submission: Uint8Array.of(9), recoveryFor: "1" });
      },
      onInput: (batch) => {
        routedInput.push(batch.events.length);
        timeline.push("input");
      },
      onCommitAcknowledged: (_acknowledgement, reason) => {
        appliedReasons.push(reason.kind);
        timeline.push(`applied:${_acknowledgement.transaction}`);
      },
      reconciler: {
        reconcile: (reason) => {
          reconcileReasons.push(reason.kind);
          return Uint8Array.of(reconcileReasons.length);
        },
        dispose: () => undefined,
      },
    });

    await orchestrator.flush();

    expect(fixture.commits).toEqual([Uint8Array.of(1), Uint8Array.of(9), Uint8Array.of(2)]);
    expect(routedInput).toEqual([1]);
    expect(fixture.resizes).toEqual([[100, 30]]);
    expect(reconcileReasons).toEqual(["initial", "source"]);
    expect(appliedReasons).toEqual(["initial", "source"]);
    expect(timeline.indexOf("applied:2")).toBeLessThan(timeline.indexOf("input"));
    expect(timeline.indexOf("applied:2")).toBeLessThan(timeline.indexOf("resize"));
    expect(timeline).toContain("recovery-admitted:2");
    expect(orchestrator.closed).toBe(false);
    await orchestrator.disposeAsync();
  });

  it("publishes every successor in one recovery drain before replaying queued host work", async () => {
    const source = new FakeSource();
    const fixture = fakeSession({
      appliedCommits: true,
      delayFirstCommit: true,
      drainErrorTransaction: "1",
      preserveEventsOnDrainError: true,
      prependCommitEvent: (commitNumber) => commitNumber === 3,
    });
    const timeline: string[] = [];
    let reconcileCount = 0;
    const resize = fixture.session.resize.bind(fixture.session);
    vi.spyOn(fixture.session, "resize").mockImplementation((columns, rows) => {
      timeline.push("resize");
      return resize(columns, rows);
    });
    const orchestrator = createNativeOrchestrator({
      source,
      session: fixture.session,
      onCommitFailure: () => {
        timeline.push("failure");
        source.emit(3n);
        fixture.enqueueInput(encodedKey(1n));
        orchestrator.resize(100, 30);
        return Object.freeze({ submission: Uint8Array.of(9), recoveryFor: "1" });
      },
      onInput: () => {
        timeline.push("input");
      },
      onCommitAcknowledged: (acknowledgement) => {
        timeline.push(`applied:${acknowledgement.transaction}`);
      },
      reconciler: {
        reconcile: (reason) => {
          reconcileCount += 1;
          timeline.push(`reconcile:${reason.kind}`);
          return Uint8Array.of(reconcileCount);
        },
        dispose: () => undefined,
      },
    });

    await new Promise<void>((resolve) => setImmediate(resolve));
    source.emit(2n);
    await new Promise<void>((resolve) => setImmediate(resolve));
    await orchestrator.flush();

    expect(fixture.commits).toEqual([
      Uint8Array.of(1),
      Uint8Array.of(2),
      Uint8Array.of(9),
      Uint8Array.of(3),
    ]);
    expect(fixture.commitDrainSizes).toContain(2);
    expect(timeline.indexOf("applied:3")).toBeLessThan(timeline.indexOf("applied:2"));
    expect(timeline.indexOf("applied:2")).toBeLessThan(timeline.indexOf("input"));
    expect(timeline.indexOf("applied:2")).toBeLessThan(timeline.indexOf("resize"));
    await orchestrator.disposeAsync();
  });

  it("keeps an in-flight source reconciliation reason when resize arrives during recovery", async () => {
    const source = new FakeSource();
    const fixture = fakeSession({
      appliedCommits: true,
      delayFirstCommit: true,
      drainErrorTransaction: "1",
    });
    const reconcileReasons: string[] = [];
    const secondStarted = Promise.withResolvers<void>();
    const secondReconcile = Promise.withResolvers<Uint8Array>();
    const reconciler = {
      reconcile: vi
        .fn<(reason: NativeOrchestratorReconcileReason) => Uint8Array | Promise<Uint8Array>>()
        .mockImplementationOnce((reason) => {
          reconcileReasons.push(reason.kind);
          return Uint8Array.of(reconcileReasons.length);
        })
        .mockImplementationOnce((reason) => {
          reconcileReasons.push(reason.kind);
          secondStarted.resolve();
          return secondReconcile.promise;
        })
        .mockImplementation((reason) => {
          reconcileReasons.push(reason.kind);
          return Uint8Array.of(reconcileReasons.length);
        }),
      dispose: () => undefined,
    };
    const orchestrator = createNativeOrchestrator({
      source,
      session: fixture.session,
      onCommitFailure: () => {
        orchestrator.resize(100, 30);
        secondReconcile.resolve(Uint8Array.of(2));
        return Object.freeze({ submission: Uint8Array.of(9), recoveryFor: "1" });
      },
      reconciler,
    });

    await new Promise<void>((resolve) => setImmediate(resolve));
    source.emit(2n);
    await secondStarted.promise;
    fixture.releaseDelayedCommits();
    await orchestrator.wake();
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
});
