import {
  type NativeAppliedCommit,
  type NativeCommitAcknowledgement,
  type NativeCommitContext,
  type NativeSessionHandle,
} from "@sytui/host-node";

const MAX_NATIVE_DRAIN = 128;
const MAX_NATIVE_READY_TURNS = 256;

type NativeSynchronousSession = NativeSessionHandle &
  Required<Pick<NativeSessionHandle, "waitForCommit">>;

class NativeCommitDrainError extends Error {
  readonly transaction: string | null;
  readonly recoveryRequired: boolean;
  readonly original: unknown;

  constructor(original: unknown, transaction: string | null, recoveryRequired: boolean) {
    super(original instanceof Error ? original.message : "native commit drain failed", {
      cause: original,
    });
    this.name = "NativeCommitDrainError";
    this.original = original;
    this.transaction = transaction;
    this.recoveryRequired = recoveryRequired;
  }
}

export function drainApplied(
  session: NativeSessionHandle,
  acknowledgement: NativeCommitAcknowledgement,
): NativeAppliedCommit {
  let events: readonly { readonly transaction: string; readonly applied?: NativeAppliedCommit }[];
  try {
    events = session.drainEvents(MAX_NATIVE_DRAIN);
  } catch (error: unknown) {
    const recoveryState = session.failedCommitRequiresRecovery?.();
    const transaction = session.failedCommitTransaction?.() ?? null;
    throw new NativeCommitDrainError(
      error,
      transaction,
      recoveryState ?? transaction === acknowledgement.transaction,
    );
  }
  const event = events.find((candidate) => candidate.transaction === acknowledgement.transaction);
  const applied = event?.applied;
  if (applied === undefined) {
    throw new Error(
      `native commit ${acknowledgement.transaction} did not produce an applied witness`,
    );
  }
  return applied;
}

export function canRecoverNativeCommit(
  error: unknown,
  acknowledgement: NativeCommitAcknowledgement,
  context: NativeCommitContext,
): error is NativeCommitDrainError {
  return (
    error instanceof NativeCommitDrainError &&
    error.recoveryRequired &&
    error.transaction === acknowledgement.transaction &&
    context.fullFrame !== true
  );
}

export function unwrapNativeCommitError(error: unknown): unknown {
  return error instanceof NativeCommitDrainError ? error.original : error;
}

export function hasNativeSynchronousCommit(
  session: NativeSessionHandle,
): session is NativeSynchronousSession {
  return session.waitForCommit !== undefined;
}

export function waitForNativeCommit(session: NativeSynchronousSession, transaction: string): void {
  if (session.waitForCommit(transaction)) return;
  throw new Error(
    `native commit ${transaction} did not become ready before the bounded native completion deadline`,
  );
}

export async function waitForNativeCommitAsync(
  session: NativeSessionHandle,
  transaction: string,
): Promise<void> {
  const pendingReady = session.pendingReadyEvents;
  for (let turn = 0; turn < MAX_NATIVE_READY_TURNS; turn += 1) {
    const ready = pendingReady === undefined ? session.pendingEvents() : pendingReady.call(session);
    if (ready > 0) return;
    await new Promise<void>((resolve) => setImmediate(resolve));
  }
  throw new Error(
    `native commit ${transaction} did not become ready within ${MAX_NATIVE_READY_TURNS} event-loop turns`,
  );
}
