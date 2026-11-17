import { type NativeSemanticEvent, type NativeSessionHandle } from "../../src/host/index.ts";

export function fakeSession(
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

export function failingDisposalSession(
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

export function recoveryFailureSession(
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

export function requireAggregateError(value: unknown): AggregateError {
  if (value instanceof AggregateError) return value;
  throw new Error("expected aggregate disposal error");
}

export type WakeHandlerRef = { current: (() => void) | null };

export function wrapWakeHandler(
  handler: (() => void) | null,
  beforeWake: () => void,
): (() => void) | null {
  if (handler === null) return null;
  return () => {
    beforeWake();
    handler();
  };
}

export function invokeWakeHandler(reference: WakeHandlerRef): void {
  const handler = reference.current;
  if (handler === null) throw new Error("wake handler was not registered");
  handler();
}

export function oneResizeBatch(sequence: number): Uint8Array {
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

export const duplicateContext = {
  sessionGeneration: "1",
  sceneRevision: "1",
  rootEpoch: "1",
  columns: 80,
  rows: 24,
  fullFrame: true,
} as const;

export function queuedReconcile<T>(submissions: readonly T[]): () => T | null {
  let index = 0;
  return () => submissions[index++] ?? null;
}

export function fullFrameFailureFixture(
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

export function fullFrameAdmissionFailureFixture(): ReturnType<typeof fullFrameFailureFixture> {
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

export function concurrentAdmissionFailureFixture(failure: Error): {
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

export function duplicateAdmissionFixture(): {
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

export function recoveryAdmissionCollisionFixture(failure: Error): {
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
