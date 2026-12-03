import type { NativeCommitSubmission } from "./host/index.ts";
import { isStaleCommitRefusal } from "./host/native-stale-commit.ts";
import {
  decodeSliceMutationCommit,
  encodeSliceMutationCommit,
  type SliceMutation,
} from "./jsx/index.ts";

import { clearQueuedNativeCommits } from "./native-facade-root-support.ts";
import type {
  NativeFacadePendingCommit,
  NativeFacadePendingPublication,
} from "./native-facade-commit.ts";

type NativeFacadeRecovery = Readonly<{
  readonly submission: NativeCommitSubmission;
  readonly recoveryFor: string;
}>;

const MAX_U64 = (1n << 64n) - 1n;
const MAX_U64_DECIMAL = MAX_U64.toString(10);
export function handleNativeFacadeCommitFailure(options: {
  readonly transaction: string | null;
  readonly recoveryRequired: boolean | undefined;
  readonly error: unknown;
  readonly pendingCommits: Map<string, NativeFacadePendingCommit>;
  readonly pendingCommitQueue: NativeFacadePendingCommit[];
  readonly pendingPublications: NativeFacadePendingPublication[];
  readonly recoveryTransactions: Set<string>;
  readonly onRecoverableError: (error: unknown) => void;
}): NativeFacadeRecovery | undefined {
  const { transaction } = options;
  const pending = transaction === null ? undefined : options.pendingCommits.get(transaction);
  const recoveryReplay = transaction !== null && options.recoveryTransactions.has(transaction);
  // A recovery replay a newer commit overtook is superseded like any other dropped commit.
  const superseded = options.recoveryRequired !== true && isStaleCommitRefusal(options.error);
  if (
    options.recoveryRequired === true &&
    options.error !== undefined &&
    transaction !== null &&
    pending !== undefined &&
    pending.context.fullFrame !== true &&
    !recoveryReplay
  ) {
    const bytes = reencodeRecoveryBatch(
      pending.bytes,
      transaction,
      options.pendingCommits,
      options.pendingCommitQueue,
    );
    options.onRecoverableError(options.error);
    options.recoveryTransactions.add(transaction);
    return Object.freeze({
      submission: Object.freeze({
        bytes,
        context: Object.freeze({
          ...pending.context,
          fullFrame: true,
          recoveryOfTransaction: transaction,
        }),
      }),
      recoveryFor: transaction,
    });
  }
  if (options.recoveryRequired === true) {
    // Queued frames were never admitted and no recovery replay carries them: restore their mutations.
    clearQueuedNativeCommits(options.pendingCommitQueue);
    options.pendingCommits.clear();
    options.pendingPublications.length = 0;
    options.recoveryTransactions.clear();
  } else if (!superseded && (pending?.context.fullFrame === true || recoveryReplay)) {
    if (transaction !== null) options.recoveryTransactions.delete(transaction);
    clearQueuedNativeCommits(options.pendingCommitQueue);
    options.pendingCommits.clear();
    options.pendingPublications.length = 0;
  } else if (transaction !== null) {
    options.recoveryTransactions.delete(transaction);
    options.pendingCommits.delete(transaction);
  }
  return undefined;
}

function reencodeRecoveryBatch(
  bytes: Uint8Array,
  failedTransaction: string,
  pendingCommits: ReadonlyMap<string, NativeFacadePendingCommit>,
  pendingCommitQueue: readonly NativeFacadePendingCommit[],
): Uint8Array {
  const batch = decodeSliceMutationCommit(bytes);
  const commitIndex = batch.operations.findIndex((operation) => operation.kind === "commit");
  const commit = batch.operations[commitIndex];
  if (commit === undefined || commit.kind !== "commit") {
    throw new Error("native recovery batch has no terminal commit operation");
  }
  const failed = parseTransaction(failedTransaction);
  if (commit.transaction !== failed) {
    throw new Error("native recovery batch transaction does not match its failed admission");
  }
  const transaction = nextRecoveryTransaction(failed, pendingCommits, pendingCommitQueue);
  const operations: SliceMutation[] = [
    ...batch.operations.slice(0, commitIndex),
    Object.freeze({ kind: "commit", transaction }),
  ];
  return encodeSliceMutationCommit(
    Object.freeze({ revision: batch.revision, operations: Object.freeze(operations) }),
  );
}

function nextRecoveryTransaction(
  failedTransaction: bigint,
  pendingCommits: ReadonlyMap<string, NativeFacadePendingCommit>,
  pendingCommitQueue: readonly NativeFacadePendingCommit[],
): bigint {
  const occupied = new Set<bigint>([failedTransaction]);
  for (const transaction of pendingCommits.keys()) {
    const parsed = parseTransactionOrNull(transaction);
    if (parsed !== null) occupied.add(parsed);
  }
  for (const pending of pendingCommitQueue) {
    const queued = decodeSliceMutationCommit(pending.bytes).operations.find(
      (operation) => operation.kind === "commit",
    );
    if (queued?.kind === "commit") occupied.add(queued.transaction);
  }
  let candidate = failedTransaction + 1n;
  while (candidate <= MAX_U64 && occupied.has(candidate)) candidate += 1n;
  if (candidate > MAX_U64) throw new Error("native recovery transaction sequence exhausted");
  return candidate;
}

function parseTransaction(value: string): bigint {
  const parsed = parseTransactionOrNull(value);
  if (parsed === null) throw new Error("native recovery failed transaction is not canonical");
  return parsed;
}

function parseTransactionOrNull(value: string): bigint | null {
  if (
    !/^[1-9][0-9]*$/u.test(value) ||
    value.length > MAX_U64_DECIMAL.length ||
    (value.length === MAX_U64_DECIMAL.length && value > MAX_U64_DECIMAL)
  )
    return null;
  return BigInt(value);
}
