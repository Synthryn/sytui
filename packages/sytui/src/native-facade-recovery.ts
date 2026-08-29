import type { NativeSliceCommitRecovery } from "@sytui/host-node";

import type {
  NativeFacadePendingCommit,
  NativeFacadePendingPublication,
} from "./native-facade-commit.ts";

export function handleNativeFacadeCommitFailure(options: {
  readonly transaction: string | null;
  readonly recoveryRequired: boolean | undefined;
  readonly error: unknown;
  readonly pendingCommits: Map<string, NativeFacadePendingCommit>;
  readonly pendingCommitQueue: NativeFacadePendingCommit[];
  readonly pendingPublications: NativeFacadePendingPublication[];
  readonly recoveryTransactions: Set<string>;
  readonly onRecoverableError: (error: unknown) => void;
}): NativeSliceCommitRecovery | undefined {
  const { transaction } = options;
  const pending = transaction === null ? undefined : options.pendingCommits.get(transaction);
  const recoveryReplay = transaction !== null && options.recoveryTransactions.has(transaction);
  if (
    options.recoveryRequired === true &&
    options.error !== undefined &&
    transaction !== null &&
    pending !== undefined &&
    pending.context.fullFrame !== true &&
    !recoveryReplay
  ) {
    options.onRecoverableError(options.error);
    options.recoveryTransactions.add(transaction);
    return Object.freeze({
      submission: Object.freeze({
        bytes: new Uint8Array(pending.bytes),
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
    options.pendingCommitQueue.length = 0;
    options.pendingCommits.clear();
    options.pendingPublications.length = 0;
    options.recoveryTransactions.clear();
  } else if (pending?.context.fullFrame === true || recoveryReplay) {
    if (transaction !== null) options.recoveryTransactions.delete(transaction);
    options.pendingCommitQueue.length = 0;
    options.pendingCommits.clear();
    options.pendingPublications.length = 0;
  } else if (transaction !== null) {
    options.pendingCommits.delete(transaction);
  }
  return undefined;
}
