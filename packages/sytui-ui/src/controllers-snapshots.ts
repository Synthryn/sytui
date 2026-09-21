import type {
  ApprovalQueueSnapshot,
  ControllerSnapshot,
  OutlineSnapshot,
  SelectionSnapshot,
  StructuredToolPartSnapshot,
  ToastQueueSnapshot,
  TreeSnapshot,
} from "./controllers-models.ts";

export function isStructuredToolPartSnapshot(
  snapshot: ControllerSnapshot,
): snapshot is StructuredToolPartSnapshot {
  return "kind" in snapshot && snapshot.kind === "structured-tool-parts";
}

export function isApprovalQueueSnapshot(
  snapshot: ControllerSnapshot,
): snapshot is ApprovalQueueSnapshot {
  return "kind" in snapshot && snapshot.kind === "approval-queue";
}

export function isSelectionSnapshot(snapshot: ControllerSnapshot): snapshot is SelectionSnapshot {
  return "kind" in snapshot && snapshot.kind === "selection";
}

export function isSelectionOrTreeSnapshot(
  snapshot: ControllerSnapshot,
): snapshot is SelectionSnapshot | TreeSnapshot | OutlineSnapshot {
  return isSelectionSnapshot(snapshot) || isTreeSnapshot(snapshot);
}

export function isTreeSnapshot(
  snapshot: ControllerSnapshot,
): snapshot is TreeSnapshot | OutlineSnapshot {
  return "kind" in snapshot && (snapshot.kind === "tree" || snapshot.kind === "outline");
}

export function isToastQueueSnapshot(snapshot: ControllerSnapshot): snapshot is ToastQueueSnapshot {
  return "kind" in snapshot && snapshot.kind === "toast-queue";
}
