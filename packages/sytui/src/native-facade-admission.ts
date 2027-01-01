import type {
  NativeCommitSubmission,
  NativeOrchestratorOptions,
  NativeCommitContext,
} from "./host/index.ts";

import type { NativeFacadePendingCommit } from "./native-facade-commit.ts";
import { isNativeUint8Array } from "./runtime/native-safe.ts";

interface NativeFacadeCommitAdmissionState {
  readonly abortedRootEpochs: ReadonlySet<string>;
  readonly abortedRecoveryTransactions?: Set<string>;
  readonly nativeRecoveryTransactions: Set<string>;
  readonly pendingCommitQueue: NativeFacadePendingCommit[];
  readonly pendingCommits: Map<string, NativeFacadePendingCommit>;
}

export function createNativeFacadeCommitAdmissionHandler(
  state: NativeFacadeCommitAdmissionState,
): NonNullable<NativeOrchestratorOptions["onCommitAdmitted"]> {
  return (acknowledgement, submission, recoveryFor, kind): void => {
    // Motion frames can carry semantic context but are not facade root commits.
    if (kind === "motion") {
      if (state.pendingCommitQueue.some((pending) => pending.selectionPaint !== undefined))
        throw new Error("native selection paint cannot bind a motion transaction");
      return;
    }
    if (isNativeUint8Array(submission)) return;
    const registered = registerNativeFacadeCommit(
      acknowledgement.transaction,
      state.pendingCommitQueue,
      state.pendingCommits,
      submission,
      recoveryFor,
      state.abortedRootEpochs,
      state.abortedRecoveryTransactions,
    );
    if (registered && recoveryFor !== undefined) {
      state.nativeRecoveryTransactions.delete(recoveryFor);
      state.nativeRecoveryTransactions.add(acknowledgement.transaction);
    }
  };
}

export function registerNativeFacadeCommit(
  transaction: string,
  pendingCommitQueue: NativeFacadePendingCommit[],
  pendingCommits: Map<string, NativeFacadePendingCommit>,
  submission?: NativeCommitSubmission | Uint8Array,
  recoveryFor?: string,
  abortedRootEpochs?: ReadonlySet<string>,
  abortedRecoveryTransactions?: Set<string>,
): boolean {
  if (isNativeUint8Array(submission)) return false;
  if (recoveryFor !== undefined) {
    if (pendingCommits.get(recoveryFor)?.selectionPaint !== undefined)
      throw new Error("native selection paint cannot bind recovery");
    if (abortedRecoveryTransactions?.delete(recoveryFor) === true) return false;
    const pending = pendingCommits.get(recoveryFor);
    if (pending === undefined) {
      if (isAbortedRootSubmission(submission, abortedRootEpochs)) return false;
      throw new Error("native recovery admission cannot be linked to its retained commit");
    }
    if (transaction === recoveryFor || pendingCommits.has(transaction)) {
      throw new Error("native recovery admission cannot be linked to its retained commit");
    }
    const replacement = replacePendingSubmission(pending, submission);
    pendingCommits.delete(recoveryFor);
    pendingCommits.set(transaction, replacement);
    return true;
  }
  if (
    pendingCommitQueue.some((pending) => pending.selectionPaint !== undefined) &&
    (submission === undefined || submission.context === undefined)
  )
    throw new Error("native selection paint requires an exact submitted context");
  const pendingIndex = pendingCommitIndex(pendingCommitQueue, submission);
  if (pendingIndex === -1) {
    if (isAbortedRootSubmission(submission, abortedRootEpochs)) return false;
    throw new Error("native admission cannot be linked to its retained commit");
  }
  const pending = pendingCommitQueue[pendingIndex];
  if (pending === undefined || pendingCommits.has(transaction)) {
    throw new Error("native admission cannot be linked to its retained commit");
  }
  const replacement = replacePendingSubmission(pending, submission);
  pendingCommitQueue.splice(pendingIndex, 1);
  pendingCommits.set(transaction, replacement);
  replacement.selectionPaint?.bind(transaction);
  return true;
}

/** Whether the entry a submission was queued with is still there: the frame is withdrawn without it. */
export function isNativeCommitQueued(
  pendingCommitQueue: readonly NativeFacadePendingCommit[],
  submission: NativeCommitSubmission,
): boolean {
  return pendingCommitIndex(pendingCommitQueue, submission) !== -1;
}

function pendingCommitIndex(
  pendingCommitQueue: readonly NativeFacadePendingCommit[],
  submission: NativeCommitSubmission | Uint8Array | undefined,
): number {
  try {
    if (
      submission === undefined ||
      isNativeUint8Array(submission) ||
      submission.context === undefined
    )
      return pendingCommitQueue.length === 0 ? -1 : 0;
    return pendingCommitQueue.findIndex((pending) => matchesPendingCommit(pending, submission));
  } catch {
    // An unreadable submission matches no pending commit.
    return -1;
  }
}

function matchesPendingCommit(
  pending: NativeFacadePendingCommit,
  submission: NativeCommitSubmission,
): boolean {
  const context = submission.context;
  if (context === undefined) return false;
  const pendingContext = pending.context;
  if (
    pendingContext.sessionGeneration !== context.sessionGeneration ||
    pendingContext.sceneRevision !== context.sceneRevision ||
    pendingContext.rootEpoch !== context.rootEpoch ||
    pendingContext.columns !== context.columns ||
    pendingContext.rows !== context.rows ||
    !sameNativeValue(pendingContext, context)
  )
    return false;
  if (pending.bytes.byteLength !== submission.bytes.byteLength) return false;
  for (let index = 0; index < pending.bytes.byteLength; index += 1) {
    if (pending.bytes[index] !== submission.bytes[index]) return false;
  }
  return true;
}

function sameNativeValue(
  left: unknown,
  right: unknown,
  seen = new WeakMap<object, object>(),
): boolean {
  if (Object.is(left, right)) return true;
  if (left === null || right === null || typeof left !== "object" || typeof right !== "object")
    return false;
  if (Object.getPrototypeOf(left) !== Object.getPrototypeOf(right)) return false;
  const existing = seen.get(left);
  if (existing !== undefined) return existing === right;
  seen.set(left, right);
  const leftKeys = Reflect.ownKeys(left);
  const rightKeys = Reflect.ownKeys(right);
  if (leftKeys.length !== rightKeys.length) return false;
  for (const key of leftKeys) {
    if (!rightKeys.includes(key)) return false;
    const leftDescriptor = Object.getOwnPropertyDescriptor(left, key);
    const rightDescriptor = Object.getOwnPropertyDescriptor(right, key);
    if (
      leftDescriptor === undefined ||
      rightDescriptor === undefined ||
      !("value" in leftDescriptor) ||
      !("value" in rightDescriptor) ||
      !sameNativeValue(leftDescriptor.value, rightDescriptor.value, seen)
    )
      return false;
  }
  return true;
}

function isAbortedRootSubmission(
  submission: NativeCommitSubmission | Uint8Array | undefined,
  abortedRootEpochs: ReadonlySet<string> | undefined,
): boolean {
  try {
    return (
      submission !== undefined &&
      !isNativeUint8Array(submission) &&
      submission.context !== undefined &&
      abortedRootEpochs?.has(submission.context.rootEpoch) === true
    );
  } catch {
    // An unreadable submission is not from an aborted root epoch.
    return false;
  }
}

function replacePendingSubmission(
  pending: NativeFacadePendingCommit,
  submission: NativeCommitSubmission | Uint8Array | undefined,
): NativeFacadePendingCommit {
  if (submission === undefined) return pending;
  if (isNativeUint8Array(submission)) {
    return Object.freeze({ ...pending, bytes: new Uint8Array(submission) });
  }
  return Object.freeze({
    ...pending,
    bytes: new Uint8Array(submission.bytes),
    ...(submission.context === undefined ? {} : { context: submission.context }),
  });
}

export function sameNativeFacadePublicationContext(
  first: NativeCommitContext,
  second: NativeCommitContext,
): boolean {
  return (
    first.sessionGeneration === second.sessionGeneration &&
    first.sceneRevision === second.sceneRevision &&
    first.rootEpoch === second.rootEpoch &&
    first.frame === second.frame &&
    first.columns === second.columns &&
    first.rows === second.rows &&
    sameNativeTargetBindings(first.targetBindings, second.targetBindings)
  );
}

function sameNativeTargetBindings(
  first: NativeCommitContext["targetBindings"],
  second: NativeCommitContext["targetBindings"],
): boolean {
  if (first === undefined || second === undefined) return first === second;
  return (
    first.length === second.length &&
    first.every((binding, index) => {
      const candidate = second[index];
      return (
        candidate !== undefined &&
        binding.publicNode === candidate.publicNode &&
        binding.nativeNode === candidate.nativeNode &&
        binding.generation === candidate.generation
      );
    })
  );
}
