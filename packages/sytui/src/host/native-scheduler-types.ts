import type { NativeCommitSubmission } from "./native.ts";

/** A commit submission accepted by the native session. */
export type NativeSliceCommitSubmission = NativeCommitSubmission | Uint8Array;

/** Metadata retained while an admitted commit is waiting for its completion. */
export interface NativeSlicePendingAdmission {
  readonly fullFrame: boolean;
}

/** Explicitly links a recovery submission to its uncertain output admission. */
export interface NativeSliceCommitRecoveryEnvelope {
  readonly submission: NativeSliceCommitSubmission;
  readonly recoveryFor: string;
}

/** A commit to submit after recovering from an uncertain output write. */
export type NativeSliceCommitRecovery =
  | NativeSliceCommitSubmission
  | NativeSliceCommitRecoveryEnvelope;
