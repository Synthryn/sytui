import { vi } from "vitest";
import {
  createNativeOrchestrator,
  type NativeCommitContext,
  type NativeOrchestratorSourceCommit,
  type NativeOrchestratorSource,
  type NativeSessionHandle,
  type NativeSemanticEvent,
  type SemanticEventTarget,
} from "../../src/host/index.ts";

export const target: SemanticEventTarget = { session: 7n, node: 11n, generation: 1n };

export function encodedKey(token: bigint): Uint8Array {
  const text = new TextEncoder().encode("Enter");
  const bytes = new Uint8Array(10 + 1 + 8 + 1 + 24 + 1 + 8 + 4 + text.length + 1 + 2 + 1);
  const view = new DataView(bytes.buffer);
  bytes.set([0x53, 0x59, 0x54, 0x45]);
  view.setUint16(6, 1, true);
  view.setUint16(8, 1, true);
  let offset = 10;
  bytes[offset] = 1;
  offset += 1;
  view.setBigUint64(offset, token, true);
  offset += 8;
  bytes[offset] = 1;
  offset += 1;
  view.setBigUint64(offset, target.session, true);
  offset += 8;
  view.setBigUint64(offset, target.node, true);
  offset += 8;
  view.setBigUint64(offset, target.generation, true);
  offset += 8;
  bytes[offset] = 1;
  offset += 1;
  view.setBigUint64(offset, token, true);
  offset += 8;
  view.setUint32(offset, text.length, true);
  offset += 4;
  bytes.set(text, offset);
  offset += text.length;
  bytes[offset] = 0;
  offset += 1;
  view.setUint16(offset, 0, true);
  offset += 2;
  bytes[offset] = 0;
  return bytes;
}

export class FakeSource implements NativeOrchestratorSource {
  #listener: ((commit: NativeOrchestratorSourceCommit) => void) | null = null;
  disposed = false;

  subscribe(listener: (commit: NativeOrchestratorSourceCommit) => void): () => void {
    this.#listener = listener;
    return () => {
      this.#listener = null;
    };
  }

  emit(revision: bigint): void {
    this.#listener?.({ revision, changes: [{ kind: "source" }] });
  }

  emitCommit(commit: NativeOrchestratorSourceCommit): void {
    this.#listener?.(commit);
  }

  whenIdle(): Promise<void> {
    return Promise.resolve();
  }

  dispose(): void {
    this.disposed = true;
    this.#listener = null;
  }
}

export function fakeSession(
  options: {
    readonly appliedCommits?: boolean;
    readonly delayCommits?: boolean;
    readonly delayFirstCommit?: boolean;
    readonly transactionForCommit?: (commitNumber: number) => string;
    readonly prependCommitEvent?: (commitNumber: number) => boolean;
    readonly preserveEventsOnDrainError?: boolean;
    readonly drainErrorTransaction?: string;
    readonly drainError?: Error;
    readonly drainErrorRequiresRecovery?: boolean;
  } = {},
): {
  readonly session: NativeSessionHandle;
  readonly commits: Uint8Array[];
  readonly commitDrainSizes: number[];
  readonly resizes: Array<readonly [number, number]>;
  readonly disposeCalls: () => number;
  setOutputRecoveryTransaction(transaction: string | null): void;
  setDrainErrorTransaction(transaction: string | null): void;
  enqueue(event: NativeSemanticEvent): void;
  enqueueInput(bytes: Uint8Array): void;
  releaseDelayedCommits(): void;
} {
  let disposed = false;
  let disposeCalls = 0;
  let wakeHandler: (() => void) | null = null;
  const events: NativeSemanticEvent[] = [];
  const delayedEvents: NativeSemanticEvent[] = [];
  const input: Uint8Array[] = [];
  const commits: Uint8Array[] = [];
  const commitDrainSizes: number[] = [];
  const resizes: Array<readonly [number, number]> = [];
  let failedCommitTransaction: string | null = null;
  let failedCommitRequiresRecovery = false;
  let outputRecoveryTransaction: string | null = null;
  let drainErrorTransaction = options.drainErrorTransaction ?? null;
  const commit = (bytes: Uint8Array) => {
    commits.push(new Uint8Array(bytes));
    const transaction = options.transactionForCommit?.(commits.length) ?? String(commits.length);
    const event: NativeSemanticEvent = {
      kind: "commit",
      transaction,
      nodeCount: 0,
      ...(options.appliedCommits
        ? {
            applied: {
              transaction,
              sessionGeneration: "1",
              sceneRevision: "0",
              rootEpoch: "0",
              columns: 80,
              rows: 24,
            },
          }
        : {}),
    };
    if (
      options.delayCommits === true ||
      (options.delayFirstCommit === true && commits.length === 1)
    )
      delayedEvents.push(event);
    else {
      if (options.prependCommitEvent?.(commits.length) === true) events.unshift(event);
      else events.push(event);
      wakeHandler?.();
    }
    return { accepted: true, transaction, queued: 1, woke: true };
  };
  const session: NativeSessionHandle = {
    dispose: () => {
      disposeCalls += 1;
      disposed = true;
      events.length = 0;
      delayedEvents.length = 0;
      input.length = 0;
    },
    close: () => {
      disposed = true;
      events.length = 0;
      delayedEvents.length = 0;
      input.length = 0;
    },
    isDisposed: () => disposed,
    commit,
    commitWithContext: (bytes: Uint8Array, _context: NativeCommitContext) => commit(bytes),
    drainEvents: (maximum) => {
      if (drainErrorTransaction !== null) {
        failedCommitTransaction = drainErrorTransaction;
        failedCommitRequiresRecovery = options.drainErrorRequiresRecovery ?? true;
        outputRecoveryTransaction = drainErrorTransaction;
        drainErrorTransaction = null;
        if (options.preserveEventsOnDrainError !== true) events.length = 0;
        delayedEvents.length = 0;
        throw options.drainError ?? new Error("native output failed");
      }
      const drained = events.splice(0, maximum);
      commitDrainSizes.push(drained.length);
      if (
        outputRecoveryTransaction !== null &&
        drained.some((event) => event.transaction !== outputRecoveryTransaction)
      ) {
        outputRecoveryTransaction = null;
      }
      return drained;
    },
    failedCommitTransaction: () => {
      const transaction = failedCommitTransaction;
      failedCommitTransaction = null;
      failedCommitRequiresRecovery = false;
      return transaction;
    },
    failedCommitRequiresRecovery: () => failedCommitRequiresRecovery,
    outputRecoveryTransaction: () => outputRecoveryTransaction,
    pendingEvents: () => events.length + delayedEvents.length,
    pendingReadyEvents: () => events.length,
    feedInput: () => 0,
    drainInputEvents: (maximum) => input.splice(0, maximum)[0] ?? new Uint8Array(),
    pendingInputEvents: () => input.length,
    resize: (columns, rows) => {
      resizes.push([columns, rows]);
      return { columns, rows, sequence: String(resizes.length), woke: false };
    },
    drainOutput: () => new Uint8Array(),
    pendingOutput: () => 0,
    lastFrameRevision: () => null,
    diagnostics: () => ({
      disposed,
      pendingEvents: events.length + delayedEvents.length,
      pendingInputEvents: input.length,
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
  return {
    session,
    commits,
    commitDrainSizes,
    resizes,
    disposeCalls: () => disposeCalls,
    setOutputRecoveryTransaction: (transaction) => {
      outputRecoveryTransaction = transaction;
    },
    setDrainErrorTransaction: (transaction) => {
      drainErrorTransaction = transaction;
    },
    enqueue: (event) => {
      events.push(event);
      wakeHandler?.();
    },
    enqueueInput: (bytes) => {
      input.push(bytes);
      wakeHandler?.();
    },
    releaseDelayedCommits: () => {
      events.push(...delayedEvents.splice(0));
      if (events.length > 0) wakeHandler?.();
    },
  };
}

export function standaloneInputFixture(
  kind: "records" | "semantic",
  recovery: boolean,
  onDelivery?: () => void | Promise<void>,
  sessionOwnership: "app" | "caller" = "app",
) {
  const source = new FakeSource();
  const fixture = fakeSession({
    appliedCommits: true,
    ...(recovery ? { drainErrorTransaction: "1" } : {}),
  });
  const seen: string[] = [];
  const session: NativeSessionHandle = {
    ...fixture.session,
    drainInputEventsWithProvenance: (maximum) => {
      const bytes = fixture.session.drainInputEvents(maximum);
      if (bytes.length === 0) return { bytes, admissions: [], events: [] };
      return {
        bytes: kind === "semantic" ? bytes : new Uint8Array(),
        admissions: [
          {
            sequence: "1",
            admissionId: "read-1",
            transaction: "1",
            sceneRevision: "0",
            rootEpoch: "0",
          },
        ],
        ...(kind === "records"
          ? {
              events: [
                {
                  sequence: "1",
                  routeGeneration: "native",
                  event: { type: "text" as const, text: "x", routeGeneration: "native" },
                  target: null,
                },
              ],
            }
          : {}),
      };
    },
  };
  const reconcilerDispose = vi.fn<() => void>();
  const orchestrator = createNativeOrchestrator({
    source,
    session,
    sessionOwnership,
    reconciler: { reconcile: () => Uint8Array.of(1), dispose: reconcilerDispose },
    ...(kind === "records"
      ? {
          onInputRecords: () => {
            seen.push("records");
            return onDelivery?.();
          },
        }
      : {
          onInput: () => {
            seen.push("semantic");
            return onDelivery?.();
          },
        }),
    onCommitFailure: () => {
      fixture.enqueueInput(encodedKey(1n));
      return { submission: Uint8Array.of(9), recoveryFor: "1" };
    },
  });
  return {
    orchestrator,
    source,
    session,
    reconcilerDispose,
    disposeCalls: fixture.disposeCalls,
    seen,
    enqueueAfterFlush: () => {
      if (!recovery) fixture.enqueueInput(encodedKey(1n));
    },
  };
}
