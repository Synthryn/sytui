/** Bounded deadlines shared by application prefixes and terminal transport. */
export interface SytuiKeymapTimeoutProfile {
  readonly applicationMs: number;
  readonly transportMs: number;
}

/** A normalized route available while a composite key prefix is pending. */
export interface SytuiKeySequenceContract {
  readonly id: string;
  readonly commandId: string;
  readonly signature: string;
  readonly display: string;
  readonly sequence: readonly {
    readonly key: string;
    readonly modifiers?: readonly ("alt" | "control" | "meta" | "shift" | "super")[];
  }[];
}

/** Stable overlap metadata suitable for an actionable help surface. */
export interface SytuiKeySequenceConflict {
  readonly kind: "exact" | "prefix";
  readonly signature: string;
  readonly conflictingSignature: string;
  readonly contractId: string;
  readonly conflictingContractId: string;
  readonly commandId: string;
  readonly conflictingCommandId: string;
}

/**
 * Live progress and ambiguity metadata for multi-stroke keyboard routes.
 *
 * `contracts` and `conflicts` are computed on first read. `conflicts` holds at
 * most the first 512 overlaps in stable order; `conflictCount` is the total.
 */
export interface SytuiKeySequenceProgress {
  readonly pending: readonly SytuiKeySequenceContract["sequence"][number][];
  readonly pendingDisplay: string | null;
  readonly pendingSinceMs: number | null;
  readonly pendingDeadlineMs: number | null;
  readonly timeoutMs: number;
  readonly allowOverlapping: boolean;
  readonly contracts: readonly SytuiKeySequenceContract[];
  readonly conflicts: readonly SytuiKeySequenceConflict[];
  readonly conflictCount: number;
}
