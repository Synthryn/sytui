import type {
  PrivateRuntimeDirectoryOwnership,
  PrivateRuntimeOwnership,
} from "./private-runtime-shared.ts";
import type { PrivateRuntimeCleanupStageJournal } from "./private-runtime-cleanup-journal.ts";
import type { ScavengeCursorLocation } from "./private-runtime-scavenge.ts";

export const PRIVATE_RUNTIME_REMOVE_STAGE_RECORD = ".sytui-remove-record" as const;
export const PRIVATE_RUNTIME_REMOVE_STAGE_RECORD_TEMP_PREFIX = ".sytui-remove-record-" as const;
export const PRIVATE_RUNTIME_REMOVE_STAGE_HEADER = "sytui-private-runtime-remove-v1" as const;
export const PRIVATE_RUNTIME_REMOVE_STAGE_RECORD_BYTES = 1_024;

export type RemovalStageState = "moved" | "prepared" | "removed";
export type RemovalOwnership = PrivateRuntimeDirectoryOwnership | PrivateRuntimeOwnership;

export interface RemovalStageRecord {
  readonly ownerPid: number;
  readonly ownerStartToken: string;
  readonly state: RemovalStageState;
  readonly parent: PrivateRuntimeDirectoryOwnership;
  readonly sourceName: string;
  readonly source: PrivateRuntimeDirectoryOwnership;
  readonly lock: { readonly device: number; readonly inode: number } | null;
  readonly ownerRequired: boolean;
}

export interface RemovalStage {
  readonly parentDescriptor: number;
  readonly parentPath: string;
  readonly directory: string;
  descriptor: number | null;
  entryDescriptor: number | null;
  readonly path: string;
  readonly recordPath: string;
  readonly identity: PrivateRuntimeDirectoryOwnership;
  readonly ownerStartToken: string;
  readonly cleanupJournal: PrivateRuntimeCleanupStageJournal | null;
  readonly cursorLocation?: ScavengeCursorLocation;
}
