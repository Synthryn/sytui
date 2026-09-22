export type NativeRetirementOutcome =
  | "retired"
  | "removed"
  | "missing"
  | "retryable"
  | "preserved"
  | "conflict"
  | "unsupported";

export interface NativeRetirementRequest {
  readonly sourceParent: string;
  readonly sourceName: string;
  readonly sourceDevice: bigint;
  readonly sourceInode: bigint;
  readonly stageParent: string;
  readonly stageName: string;
  readonly parentDevice: bigint;
  readonly parentInode: bigint;
  readonly stageDevice: bigint;
  readonly stageInode: bigint;
  readonly authorityRoot: string;
  readonly rootDevice: bigint;
  readonly rootInode: bigint;
}

export interface NativeEntryRemovalRequest {
  readonly parent: string;
  readonly name: string;
  readonly device: bigint;
  readonly inode: bigint;
  readonly links: bigint;
  readonly parentDevice: bigint;
  readonly parentInode: bigint;
  readonly authorityRoot: string;
  readonly rootDevice: bigint;
  readonly rootInode: bigint;
}

export interface NativeRetirementResult {
  readonly outcome: NativeRetirementOutcome;
  readonly device: bigint | null;
  readonly inode: bigint | null;
}
