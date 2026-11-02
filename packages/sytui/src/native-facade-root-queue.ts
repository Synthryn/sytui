import type {
  InputInteractionHost,
  NativeCommitEvidence,
  NativeInteractionRouteBridge,
  NativeOrchestrator,
} from "@sytui/host-node";

import {
  flushPendingNativePublicationsForEpoch,
  type NativeFacadePendingCommit,
  type NativeFacadePendingPublication,
} from "./native-facade-commit.ts";
import type { NativeFacadeCommitAuthority } from "./native-facade-authority.ts";
import { applyNativeFacadeRootCommit } from "./native-facade-root-apply.ts";
import { stageNativeRootCorrelation } from "./native-facade-root-support.ts";
import type { NativeRootCommit } from "./native-root.ts";

export interface NativeFacadeRootQueueOptions {
  readonly publicationReady?: (commit: NativeRootCommit) => boolean;
  readonly abort: (commit: NativeRootCommit) => void;
  readonly abortedRootEpochs: Set<string>;
  readonly appliedRootEpoch: () => bigint;
  readonly committedRootEpoch: () => bigint;
  readonly committedViewport: { columns: number; rows: number };
  readonly committedViewportEpoch: () => bigint;
  readonly currentAuthority?: () => NativeFacadeCommitAuthority;
  readonly getLastNativeCommit: () => NativeCommitEvidence | null;
  readonly getNativeRouteBridge: () => NativeInteractionRouteBridge | null;
  readonly getOrchestrator: () => NativeOrchestrator | null;
  readonly getPendingRootCommit: () => NativeRootCommit | null;
  readonly getPreparedRootCommit: () => NativeRootCommit | null;
  readonly getRootCommitScheduled: () => boolean;
  readonly getRootEpoch: () => bigint;
  readonly getViewportEpoch: () => bigint;
  readonly interaction: InputInteractionHost | undefined;
  readonly notifySourceCommit: (source: string) => void;
  readonly onNativeRootAborted:
    | ((correlation: { readonly frame: string; readonly rootEpoch: string }) => void)
    | undefined;
  readonly onNativeRootPrepared:
    | ((correlation: { readonly frame: string; readonly rootEpoch: string }) => void)
    | undefined;
  readonly cancelledCorrelations?: Set<string>;
  readonly pendingCommitQueue: NativeFacadePendingCommit[];
  readonly pendingNativePublications: NativeFacadePendingPublication[];
  readonly recordError: (error: unknown) => void;
  readonly removeNativeOutputRootEpoch: (rootEpoch: string) => void;
  readonly requestBackgroundDrain: () => void;
  readonly setAppliedRootEpoch: (epoch: bigint) => void;
  readonly setCommittedRootEpoch: (epoch: bigint) => void;
  readonly setCommittedRootCommit: (commit: NativeRootCommit | null) => void;
  readonly setCommittedViewportEpoch: (epoch: bigint) => void;
  readonly setLastNativeCommit: (commit: NativeCommitEvidence | null) => void;
  readonly setNativeRootEpoch: (epoch: bigint) => void;
  readonly setNativeViewportEpoch: (epoch: bigint) => void;
  readonly setPendingRootCommit: (commit: NativeRootCommit | null) => void;
  readonly setPreparedRootCommit: (commit: NativeRootCommit | null) => void;
  readonly setRootCommitScheduled: (scheduled: boolean) => void;
  readonly setRootCommitTail: (tail: Promise<void>) => void;
  readonly setRootEpoch: (epoch: bigint) => void;
  readonly viewport: { readonly columns: number; readonly rows: number };
  readonly isDisposed: () => boolean;
}

export function queueNativeFacadeRootCommit(
  commit: NativeRootCommit,
  options: NativeFacadeRootQueueOptions,
): void {
  if (options.isDisposed()) return;

  if (commit.phase === "aborted") {
    options.abort(commit);
    return;
  }

  // Prepared roots must become visible to the native reconciler before the
  // source listener's already-queued scheduler microtask can run. The
  // corresponding committed phase still updates the public viewport and
  // retries evidence publication after the renderer releases its lease.
  if (commit.phase === "prepared") {
    if (commit.epoch <= options.getRootEpoch()) return;
    options.setRootEpoch(commit.epoch);
    options.setPreparedRootCommit(commit);
    stageNativeRootCorrelation(options.onNativeRootPrepared, commit, options.cancelledCorrelations);
    if (options.getOrchestrator() !== null) {
      options.notifySourceCommit("prepared-root");
      options.requestBackgroundDrain();
    }
    return;
  }

  if (options.abortedRootEpochs.has(String(commit.epoch))) return;
  if (commit.epoch <= options.committedRootEpoch()) return;
  options.setCommittedRootEpoch(commit.epoch);
  if (commit.epoch > options.getRootEpoch()) options.setRootEpoch(commit.epoch);
  options.setCommittedRootCommit(commit);
  if (options.getPreparedRootCommit()?.epoch === commit.epoch) {
    options.setPreparedRootCommit(null);
  }
  flushPendingNativePublicationsForEpoch(
    options.getNativeRouteBridge(),
    options.interaction,
    options.pendingNativePublications,
    (evidence) => options.setLastNativeCommit(evidence),
    String(commit.epoch),
    options.currentAuthority,
    options.recordError,
  );
  options.setPendingRootCommit(commit);
  if (options.getRootCommitScheduled()) return;
  options.setRootCommitScheduled(true);
  const operation = Promise.resolve().then(() => {
    options.setRootCommitScheduled(false);
    const pending = options.getPendingRootCommit();
    options.setPendingRootCommit(null);
    if (pending === null || options.isDisposed()) return undefined;
    applyQueuedNativeFacadeRootCommit(pending, options);
    return undefined;
  });
  options.setRootCommitTail(
    operation.then(
      () => undefined,
      (error: unknown) => {
        options.recordError(error);
      },
    ),
  );
}

export function applyQueuedNativeFacadeRootCommit(
  commit: NativeRootCommit,
  options: NativeFacadeRootQueueOptions,
): void {
  applyNativeFacadeRootCommit(commit, {
    publicationReady: options.publicationReady,
    appliedRootEpoch: options.appliedRootEpoch,
    committedViewport: options.committedViewport,
    committedViewportEpoch: options.committedViewportEpoch,
    notifySourceCommit: options.notifySourceCommit,
    orchestrator: options.getOrchestrator(),
    preparedRootCommit: options.getPreparedRootCommit,
    requestBackgroundDrain: options.requestBackgroundDrain,
    rootEpoch: options.getRootEpoch,
    setAppliedRootEpoch: options.setAppliedRootEpoch,
    setCommittedViewportEpoch: options.setCommittedViewportEpoch,
    setNativeViewportEpoch: options.setNativeViewportEpoch,
    setPreparedRootCommit: options.setPreparedRootCommit,
    setRootEpoch: options.setRootEpoch,
    viewport: options.viewport,
    viewportEpoch: options.getViewportEpoch,
  });
}
