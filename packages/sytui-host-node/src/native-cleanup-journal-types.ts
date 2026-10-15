export type NativeCleanupJournalOutcome =
  | "disposed"
  | "retained"
  | "preserved"
  | "busy"
  | "budget"
  | "unknown"
  | "cap"
  | "unsupported"
  | "conflict";

export type NativeCleanupStageKind = "remove" | "ownerless" | "owner-backup" | "trash-receipt";

export interface NativeCleanupJournalResult {
  readonly outcome: NativeCleanupJournalOutcome;
  readonly reserved: number;
  readonly live: number;
}

export interface NativeCleanupJournalHandle {
  readonly outcome: NativeCleanupJournalOutcome;
  readonly root: string | null;
  readonly reconcile: () => NativeCleanupJournalResult;
  readonly reserve: (kind: NativeCleanupStageKind) => NativeCleanupJournalResult;
  readonly commit: (
    kind: NativeCleanupStageKind,
    device: bigint,
    inode: bigint,
  ) => NativeCleanupJournalResult;
  readonly finalize: (device: bigint, inode: bigint) => NativeCleanupJournalResult;
  readonly preserve: (device: bigint, inode: bigint) => NativeCleanupJournalResult;
  readonly attestPreserved: (device: bigint, inode: bigint) => NativeCleanupJournalResult;
  readonly close: () => void;
}

export interface NativeScavengeCursorJournalLocation {
  readonly device: bigint;
  readonly inode: bigint;
}

export interface NativeCleanupJournalConstructor {
  new (): unknown;
  readonly forScavengeCursor?: (device: string, inode: string) => unknown;
}
