import type { NativeCommitEvidence, NativeCommitContext } from "./host/index.ts";
import {
  abortNativeRenderLayout,
  defersNativeRenderRollback,
} from "./host/render-publication-private.ts";

import type {
  handleNativeFacadeCommitAcknowledged,
  NativeFacadePendingCommit,
  NativeFacadePendingPublication,
} from "./native-facade-commit.ts";
import {
  cancelNativeRootCorrelation,
  rememberAbortedRecoveryTransaction,
  rememberAbortedRootEpoch,
} from "./native-facade-root-support.ts";
import type { NativeRootCommit } from "./native-root.ts";

export interface NativeFacadeRootAbortOptions {
  readonly matchesContext?: (context: NativeCommitContext) => boolean;
  readonly invalidateAuthority?: () => boolean;
  readonly abortedRootEpochs: Set<string>;
  readonly discardOverlayFollowups: (rootEpoch: string | bigint) => void;
  readonly output: { readonly removeRootEpoch: (rootEpoch: string) => void };
  readonly onNativeRootAborted:
    | ((correlation: { readonly frame: string; readonly rootEpoch: string }) => void)
    | undefined;
  readonly cancelledCorrelations?: Set<string>;
  readonly pendingCommitQueue: NativeFacadePendingCommit[];
  readonly pendingPublications: NativeFacadePendingPublication[];
  readonly pendingCommits: Map<string, NativeFacadePendingCommit>;
  readonly nativeRecoveryTransactions: Set<string>;
  readonly abortedRecoveryTransactions?: Set<string>;
  readonly getLastNativeCommit: () => NativeCommitEvidence | null;
  readonly setLastNativeCommit: (commit: NativeCommitEvidence | null) => void;
  readonly setNativeRootEpoch: (epoch: bigint) => void;
  readonly setNativeViewportEpoch: (epoch: bigint) => void;
  readonly getPreparedRootCommit: () => NativeRootCommit | null;
  readonly setPreparedRootCommit: (commit: NativeRootCommit | null) => void;
  readonly getPendingRootCommit: () => NativeRootCommit | null;
  readonly setPendingRootCommit: (commit: NativeRootCommit | null) => void;
  readonly getRootEpoch: () => bigint;
  readonly setRootEpoch: (epoch: bigint) => void;
  readonly getCommittedRootCommit: () => NativeRootCommit | null;
  readonly hasOrchestrator: () => boolean;
  readonly notifySourceCommit: (source: string) => void;
  readonly requestBackgroundDrain: () => void;
}

export function abortNativeFacadeRootCommit(
  commit: NativeRootCommit,
  options: NativeFacadeRootAbortOptions,
): void {
  const rootEpoch = String(commit.epoch);
  const failures: unknown[] = [];
  runRootAbortCleanup(failures, () =>
    rememberAbortedRootEpoch(options.abortedRootEpochs, commit.epoch),
  );
  runRootAbortCleanup(failures, () => options.discardOverlayFollowups(commit.epoch));
  runRootAbortCleanup(failures, () => options.output.removeRootEpoch(rootEpoch));
  discardRootAbortPendingState(commit, rootEpoch, options, failures);
  for (const [transaction, pending] of options.pendingCommits) {
    if (
      pending.context.rootEpoch !== rootEpoch ||
      options.matchesContext?.(pending.context) === false
    )
      continue;
    runRootAbortCleanup(failures, () => {
      options.pendingCommits.delete(transaction);
      options.nativeRecoveryTransactions.delete(transaction);
      if (options.abortedRecoveryTransactions !== undefined)
        rememberAbortedRecoveryTransaction(options.abortedRecoveryTransactions, transaction);
    });
  }
  runRootAbortCleanup(failures, () => {
    for (const transaction of options.nativeRecoveryTransactions) {
      if (!options.pendingCommits.has(transaction))
        options.nativeRecoveryTransactions.delete(transaction);
    }
  });
  runRootAbortCleanup(failures, () => {
    if (options.getLastNativeCommit()?.rootEpoch === rootEpoch) options.setLastNativeCommit(null);
    if (options.invalidateAuthority?.() !== false) {
      options.setNativeRootEpoch(-1n);
      options.setNativeViewportEpoch(-1n);
    }
    if (options.getPreparedRootCommit()?.epoch === commit.epoch)
      options.setPreparedRootCommit(null);
    if (options.getPendingRootCommit()?.epoch === commit.epoch) options.setPendingRootCommit(null);
    if (options.getRootEpoch() === commit.epoch) {
      options.setRootEpoch(
        options.getPreparedRootCommit()?.epoch ?? options.getCommittedRootCommit()?.epoch ?? 0n,
      );
    }
  });
  runRootAbortCleanup(failures, () =>
    abortNativeRenderLayout(commit.artifacts, commit.frameId, commit.epoch),
  );
  // Cancellation is intentionally the last stateful callback. A hostile
  // observer cannot prevent output and admission state from being discarded.
  runRootAbortCleanup(failures, () =>
    cancelNativeRootCorrelation(options.onNativeRootAborted, commit, options.cancelledCorrelations),
  );
  runRootAbortCleanup(failures, () => {
    if (
      options.hasOrchestrator() &&
      !defersNativeRenderRollback(commit.artifacts, commit.frameId, commit.epoch)
    ) {
      options.notifySourceCommit("aborted-root");
      options.requestBackgroundDrain();
    }
  });
  if (failures.length === 1) throw failures[0];
  if (failures.length > 1) throw new AggregateError(failures, "native root abort failed");
}

function discardRootAbortPendingState(
  commit: NativeRootCommit,
  rootEpoch: string,
  options: NativeFacadeRootAbortOptions,
  failures: unknown[],
): void {
  runRootAbortCleanup(failures, () => {
    for (let index = options.pendingCommitQueue.length - 1; index >= 0; index -= 1) {
      const pending = options.pendingCommitQueue[index];
      if (
        pending !== undefined &&
        pending.context.rootEpoch === rootEpoch &&
        options.matchesContext?.(pending.context) !== false
      )
        options.pendingCommitQueue.splice(index, 1);
    }
  });
  runRootAbortCleanup(failures, () =>
    discardPendingPublications(options.pendingPublications, commit, rootEpoch),
  );
}

function runRootAbortCleanup(failures: unknown[], operation: () => void): void {
  try {
    operation();
  } catch (error: unknown) {
    failures.push(error);
  }
}

function discardPendingPublications(
  pendingPublications: NativeFacadePendingPublication[],
  root: NativeRootCommit,
  rootEpoch: string,
): void {
  for (let index = pendingPublications.length - 1; index >= 0; index -= 1) {
    const publication = pendingPublications[index];
    if (publication?.rootEpoch !== rootEpoch) continue;
    const evidence = publication.evidence.commit;
    if (
      root.artifacts !== undefined &&
      (String(evidence.sessionGeneration) !== root.artifacts.sessionGeneration ||
        String(evidence.sceneRevision) !== root.artifacts.sceneRevision ||
        root.viewport === null ||
        evidence.viewport.columns !== root.viewport.columns ||
        evidence.viewport.rows !== root.viewport.rows)
    )
      continue;
    pendingPublications.splice(index, 1);
  }
}

export function cleanupNativeFacadePublicationContext(
  options: {
    readonly pendingCommits: Map<string, NativeFacadePendingCommit>;
    readonly nativeRecoveryTransactions: Set<string>;
    readonly pendingCommitQueue?: NativeFacadePendingCommit[];
    readonly pendingPublications: NativeFacadePendingPublication[];
  },
  transaction: string,
  pending: NativeFacadePendingCommit | undefined,
  matches: (first: NativeCommitContext, second: NativeCommitContext) => boolean,
  clearRootState: boolean,
): void {
  const current = options.pendingCommits.get(transaction);
  if (current === pending) options.pendingCommits.delete(transaction);
  if (current === pending || current === undefined)
    options.nativeRecoveryTransactions.delete(transaction);
  if (!clearRootState || pending === undefined) return;
  for (const [key, candidate] of options.pendingCommits) {
    if (!matches(candidate.context, pending.context)) continue;
    options.pendingCommits.delete(key);
    options.nativeRecoveryTransactions.delete(key);
  }
  const queue = options.pendingCommitQueue;
  if (queue !== undefined) {
    for (let index = queue.length - 1; index >= 0; index -= 1) {
      const candidate = queue[index];
      if (candidate !== undefined && matches(candidate.context, pending.context))
        queue.splice(index, 1);
    }
  }
  for (let index = options.pendingPublications.length - 1; index >= 0; index -= 1) {
    if (options.pendingPublications[index]?.evidence.commit.transaction === transaction)
      options.pendingPublications.splice(index, 1);
  }
}

export function guardNativeFacadeRootOutput(
  output: Parameters<typeof handleNativeFacadeCommitAcknowledged>[0]["output"],
  preserve: () => boolean,
): typeof output {
  return {
    queue: (watermark, discard) => output.queue(watermark, discard),
    ...(output.discardPrepared === undefined
      ? {}
      : {
          discardPrepared: (transaction: string) =>
            output.discardPrepared?.(transaction) ?? Promise.resolve(),
        }),
    remember: (watermark) => output.remember(watermark),
    removeRootEpoch: (epoch) => {
      if (!preserve()) output.removeRootEpoch(epoch);
    },
    settle: (watermark) => {
      if (watermark !== undefined || !preserve()) output.settle(watermark);
    },
  };
}

/**
 * A refused submission never reached the engine. When it was the one carrying a root's mutations,
 * the frame is unsent again, so aborting the root hands those mutations to the next frame instead
 * of dropping them; every later batch is a delta on top of them.
 */
export function restoreRefusedDirectFrame(
  roots: {
    readonly preparedRootCommit: NativeRootCommit | null;
    readonly pendingRootCommit: NativeRootCommit | null;
  },
  rootEpoch: string,
  refused: Uint8Array,
): void {
  for (const root of [roots.preparedRootCommit, roots.pendingRootCommit]) {
    const frame = root?.direct;
    if (root === null || frame === undefined || String(root.epoch) !== rootEpoch) continue;
    const sent = frame.encoded;
    if (
      frame.submitted &&
      frame.changed &&
      sent.length === refused.length &&
      sent.every((byte, index) => byte === refused[index])
    )
      frame.submitted = false;
  }
}

/**
 * Abort the prepared or pending root whose epoch matches a stale submission; false when none does.
 * `refused` is that submission's bytes: the root's mutations survive the abort when it carried them.
 */
export function abortNativeRootByEpoch(
  roots: {
    readonly preparedRootCommit: NativeRootCommit | null;
    readonly pendingRootCommit: NativeRootCommit | null;
  },
  rootEpoch: string,
  abort: (root: NativeRootCommit) => void,
  refused?: Uint8Array,
): boolean {
  if (refused !== undefined) restoreRefusedDirectFrame(roots, rootEpoch, refused);
  const { preparedRootCommit, pendingRootCommit } = roots;
  const root = [preparedRootCommit, pendingRootCommit].find((c) => String(c?.epoch) === rootEpoch);
  if (root === undefined || root === null) return false;
  abort(root);
  return true;
}
