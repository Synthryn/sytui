import type { NativeCommitSubmission } from "./native.ts";

export type NativeSliceCommitSubmission = NativeCommitSubmission | Uint8Array;

export interface NativeSlicePendingAdmission {
  readonly fullFrame: boolean;
}

export interface NativeSliceCommitRecoveryEnvelope {
  readonly submission: NativeSliceCommitSubmission;
  readonly recoveryFor: string;
}

export type NativeSliceCommitRecovery =
  | NativeSliceCommitSubmission
  | NativeSliceCommitRecoveryEnvelope;
