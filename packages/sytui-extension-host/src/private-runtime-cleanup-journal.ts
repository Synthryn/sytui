import {
  openNativeCleanupJournal,
  openNativeScavengeCursorCleanupJournal,
  type NativeCleanupJournalHandle,
  type NativeCleanupJournalOutcome,
  type NativeCleanupStageKind,
} from "@sytui/host-node/_private/native-cleanup-journal";
import type { RemovalStage } from "./private-runtime-removal-types.ts";
import type { ScavengeCursorLocation } from "./private-runtime-scavenge.ts";

export type { NativeCleanupJournalOutcome } from "@sytui/host-node/_private/native-cleanup-journal";

export interface PrivateRuntimeCleanupStageJournal {
  readonly handle: NativeCleanupJournalHandle;
  readonly kind: NativeCleanupStageKind;
  closed: boolean;
}

/** Reconcile bounded durable cleanup work before runtime admission. */
export function reconcilePrivateRuntimeCleanupJournal(): NativeCleanupJournalOutcome {
  const handle = openNativeCleanupJournal();
  try {
    if (handle.outcome !== "retained") return handle.outcome;
    return handle.reconcile().outcome;
  } finally {
    handle.close();
  }
}

/** Hold the process and filesystem transaction while one exact stage is created. */
export function reservePrivateRuntimeCleanupStage(
  kind: NativeCleanupStageKind,
): PrivateRuntimeCleanupStageJournal | null {
  const handle = openNativeCleanupJournal();
  if (handle.outcome !== "retained" || handle.reserve(kind).outcome !== "retained") {
    handle.close();
    return null;
  }
  return { handle, kind, closed: false };
}

/** Reserve only below the existing, identity-bound cursor coordination root. */
export function reserveScavengeCursorCleanupStage(
  location: ScavengeCursorLocation,
): PrivateRuntimeCleanupStageJournal | null {
  if (
    !Number.isSafeInteger(location.device) ||
    location.device < 0 ||
    !Number.isSafeInteger(location.inode) ||
    location.inode < 0
  )
    return null;
  const handle = openNativeScavengeCursorCleanupJournal({
    device: BigInt(location.device),
    inode: BigInt(location.inode),
  });
  if (handle.outcome !== "retained" || handle.reserve("remove").outcome !== "retained") {
    handle.close();
    return null;
  }
  return { handle, kind: "remove", closed: false };
}

/** Reconcile moved cursor stages without allocating a new container. */
export function reconcileScavengeCursorCleanupJournal(location: ScavengeCursorLocation): boolean {
  if (
    !Number.isSafeInteger(location.device) ||
    location.device < 0 ||
    !Number.isSafeInteger(location.inode) ||
    location.inode < 0
  )
    return false;
  const handle = openNativeScavengeCursorCleanupJournal({
    device: BigInt(location.device),
    inode: BigInt(location.inode),
  });
  try {
    if (handle.outcome !== "retained") return false;
    const outcome = handle.reconcile().outcome;
    return outcome === "disposed" || outcome === "preserved";
  } finally {
    handle.close();
  }
}

/** Commit one durable stage identity without accepting its caller path. */
export function commitPrivateRuntimeCleanupStage(
  journal: PrivateRuntimeCleanupStageJournal,
  device: number,
  inode: number,
): boolean {
  if (journal.closed) return false;
  if (!Number.isSafeInteger(device) || device < 0 || !Number.isSafeInteger(inode) || inode < 0)
    return false;
  return journal.handle.commit(journal.kind, BigInt(device), BigInt(inode)).outcome === "retained";
}

/** Commit a terminal Linux removal stage after its moved record is durable. */
export function commitPrivateRuntimeRemovalStage(stage: RemovalStage): boolean {
  return (
    stage.cleanupJournal === null ||
    commitPrivateRuntimeCleanupStage(
      stage.cleanupJournal,
      stage.identity.directoryDevice,
      stage.identity.directoryInode,
    )
  );
}

/** Finalize the exact journaled stage identity and release the transaction. */
export function finalizePrivateRuntimeCleanupStage(
  journal: PrivateRuntimeCleanupStageJournal,
  device: number,
  inode: number,
): boolean {
  if (journal.closed) return finalizeRecordedPrivateRuntimeCleanupStage(device, inode);
  try {
    if (!Number.isSafeInteger(device) || device < 0 || !Number.isSafeInteger(inode) || inode < 0)
      return false;
    return journal.handle.finalize(BigInt(device), BigInt(inode)).outcome === "disposed";
  } finally {
    closePrivateRuntimeCleanupStage(journal);
  }
}

/** Finalize a held stage without closing its shared journal transaction. */
export function finalizeHeldPrivateRuntimeCleanupStage(
  journal: PrivateRuntimeCleanupStageJournal,
  device: number,
  inode: number,
): boolean {
  if (journal.closed) return false;
  if (!Number.isSafeInteger(device) || device < 0 || !Number.isSafeInteger(inode) || inode < 0)
    return false;
  return journal.handle.finalize(BigInt(device), BigInt(inode)).outcome === "disposed";
}

/** Mark a journaled stage as terminally preserved for manual recovery. */
export function preservePrivateRuntimeCleanupStage(
  journal: PrivateRuntimeCleanupStageJournal,
  device: number,
  inode: number,
): NativeCleanupJournalOutcome {
  if (journal.closed) return "unknown";
  if (!Number.isSafeInteger(device) || device < 0 || !Number.isSafeInteger(inode) || inode < 0)
    return "unknown";
  return journal.handle.preserve(BigInt(device), BigInt(inode)).outcome;
}

/** Re-attest a stage before accepting its durable manual-recovery marker. */
export function attestPrivateRuntimeCleanupStagePreserved(
  journal: PrivateRuntimeCleanupStageJournal,
  device: number,
  inode: number,
): NativeCleanupJournalOutcome {
  if (journal.closed) return "unknown";
  if (!Number.isSafeInteger(device) || device < 0 || !Number.isSafeInteger(inode) || inode < 0)
    return "unknown";
  return journal.handle.attestPreserved(BigInt(device), BigInt(inode)).outcome;
}

/** Clear a held reservation after its filesystem artifacts have been rolled back. */
export function rollbackPrivateRuntimeCleanupStage(
  journal: PrivateRuntimeCleanupStageJournal,
): boolean {
  if (journal.closed) return false;
  try {
    const result = journal.handle.reconcile();
    return result.outcome === "disposed" && result.reserved === 0 && result.live === 0;
  } catch {
    return false;
  }
}

/** Release a held transaction; crash recovery retains its durable reservation. */
export function closePrivateRuntimeCleanupStage(
  journal: PrivateRuntimeCleanupStageJournal | null,
): void {
  if (journal === null || journal.closed) return;
  journal.closed = true;
  journal.handle.close();
}

function finalizeRecordedPrivateRuntimeCleanupStage(device: number, inode: number): boolean {
  if (!Number.isSafeInteger(device) || device < 0 || !Number.isSafeInteger(inode) || inode < 0)
    return false;
  const handle = openNativeCleanupJournal();
  try {
    return (
      handle.outcome === "retained" &&
      handle.finalize(BigInt(device), BigInt(inode)).outcome === "disposed"
    );
  } finally {
    handle.close();
  }
}

/** Finalize a removed stage, or retain its journal record for crash recovery. */
export function releasePrivateRuntimeCleanupStage(
  journal: PrivateRuntimeCleanupStageJournal | null,
  identity: { readonly device: number; readonly inode: number } | null,
  removed: boolean,
): void {
  if (journal !== null && identity !== null && removed) {
    void finalizePrivateRuntimeCleanupStage(journal, identity.device, identity.inode);
  } else {
    closePrivateRuntimeCleanupStage(journal);
  }
}
