import type { ControllerDispatch } from "./shared.ts";
import type { TreeControllerOptions, TreeSnapshot } from "./tree.ts";

export const MAX_OUTLINE_HISTORY = 128;
export const MAX_OUTLINE_OWNER_LENGTH = 256;

export type OutlineDropPosition = "before" | "inside" | "after";

export interface OutlineEditing {
  readonly itemId: string;
  readonly draft: string;
  readonly revision: bigint;
}

export interface OutlineSnapshot extends Omit<TreeSnapshot, "kind"> {
  readonly kind: "outline";
  readonly mode: "outline";
  readonly editing: OutlineEditing | null;
  readonly canUndo: boolean;
  readonly canRedo: boolean;
  readonly historyOwner: string;
  readonly capturedPointerId: number | null;
}

export type OutlineMutationName = "reorder" | "reparent" | "indent" | "outdent";

export type OutlineReceipt =
  | Readonly<{
      readonly kind: "rename";
      readonly status: "committed";
      readonly itemId: string;
      readonly previousLabel: string;
      readonly label: string;
      readonly revision: bigint;
      readonly owner: string;
    }>
  | Readonly<{
      readonly kind: "cancel";
      readonly status: "cancelled";
      readonly itemId: string | null;
      readonly revision: bigint;
    }>
  | Readonly<{
      readonly kind: OutlineMutationName;
      readonly status: "committed" | "noop";
      readonly sourceId: string;
      readonly targetId: string | null;
      readonly position: OutlineDropPosition;
      readonly revision: bigint;
      readonly owner: string;
    }>
  | Readonly<{
      readonly kind: "revision-conflict";
      readonly status: "rolled-back";
      readonly operation: OutlineMutationName | "rename" | "undo" | "redo";
      readonly expectedRevision: bigint;
      readonly actualRevision: bigint;
      readonly itemId?: string;
    }>
  | Readonly<{
      readonly kind: "undo" | "redo";
      readonly status: "applied" | "empty" | "owner-mismatch";
      readonly owner: string;
      readonly revision: bigint;
      readonly historyOwner?: string;
    }>
  | Readonly<{
      readonly kind: "capture";
      readonly status: "captured" | "moved" | "released" | "cancelled";
      readonly pointerId: number;
      readonly itemId: string | null;
      readonly targetId?: string | null;
    }>;

export interface OutlineDispatch extends ControllerDispatch<OutlineSnapshot> {
  readonly receipt?: OutlineReceipt;
}

export interface OutlineControllerOptions extends TreeControllerOptions {
  readonly maxHistory?: number;
  readonly historyOwner?: string;
}
