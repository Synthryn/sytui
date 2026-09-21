import type { UIActionContext, UIKey } from "@sytui/jsx";
import { collectionActionMatches } from "./collection-action-matching.ts";
import { collectionItemKeys } from "./component-utils.ts";
import { chartInteractionIndexForAction } from "./chart-action-support.ts";
import {
  approvalActionForId,
  approvalActionId,
  structuredToolPartActionForId,
  type ApprovalQueueSnapshot,
  type ControllerActionOptions,
  type ControllerInput,
  type ControllerSnapshot,
  type OutlineSnapshot,
  type SelectionSnapshot,
  type ToastQueueSnapshot,
  type TreeSnapshot,
} from "./controllers-models.ts";
import {
  isApprovalQueueSnapshot,
  isSelectionSnapshot,
  isStructuredToolPartSnapshot,
  isToastQueueSnapshot,
  isTreeSnapshot,
} from "./controllers-snapshots.ts";
import {
  canonicalIdentifier,
  controllerKeyName,
  controllerModifiers,
  matchesActionId,
} from "./controllers-validation.ts";

export function structuredToolPartActionInput(
  snapshot: ControllerSnapshot,
  context: UIActionContext,
): ControllerInput | undefined {
  if (!isStructuredToolPartSnapshot(snapshot)) return undefined;
  const action = structuredToolPartActionForId(snapshot, context.actionId);
  if (action === undefined || action.commandId !== context.commandId) return undefined;
  return { kind: "command", commandId: action.commandId, text: action.partId };
}

/** Finds the selection index represented by an action's stable item ID. */
export function selectionIndexForAction(
  snapshot: SelectionSnapshot,
  actionId: UIKey,
  nodeId?: UIKey,
): number | undefined {
  const candidate = String(actionId);
  const index = snapshot.items.findIndex(
    (item) => item.id === candidate || canonicalIdentifier(item.id) === candidate,
  );
  if (index >= 0) return index;
  const itemKeys = collectionItemKeys(snapshot.items.map((item) => item.id));
  const collections = ["list-item", "table-row", "tab", "menu-item", "data-grid-row", "segment"];
  collections.push("radio");
  for (let itemIndex = 0; itemIndex < snapshot.items.length; itemIndex += 1) {
    const item = snapshot.items[itemIndex];
    if (item === undefined) continue;
    for (const collection of collections) {
      if (
        collectionActionMatches(
          String(actionId),
          nodeId,
          collection,
          itemKeys[itemIndex],
          itemIndex,
        )
      ) {
        return itemIndex;
      }
    }
  }
  return undefined;
}

/** Finds the queue index represented by a notification action identity. */
export function toastQueueIndexForAction(
  snapshot: ToastQueueSnapshot,
  actionId: UIKey,
): number | undefined {
  const candidate = String(actionId);
  const index = snapshot.items.findIndex(
    (item) => item.id === candidate || canonicalIdentifier(item.id) === candidate,
  );
  return index < 0 ? undefined : index;
}

export interface ControllerInputTarget {
  readonly actionIndex: number | undefined;
  readonly treeItemId: string | undefined;
}

export function controllerInputTarget(
  snapshot: ControllerSnapshot,
  context: UIActionContext,
  options: ControllerActionOptions,
): ControllerInputTarget {
  const selectionIndex = isSelectionSnapshot(snapshot)
    ? selectionIndexForAction(snapshot, context.actionId, context.nodeId)
    : undefined;
  const chartIndex = chartInteractionIndexForAction(snapshot, context.actionId, context.nodeId);
  const treeIndex = isTreeSnapshot(snapshot)
    ? treeIndexForAction(snapshot, context.actionId, context.nodeId)
    : undefined;
  return {
    actionIndex: options.index ?? selectionIndex ?? chartIndex ?? treeIndex,
    treeItemId: isTreeSnapshot(snapshot)
      ? treeItemIdForAction(snapshot, context.actionId, context.nodeId)
      : undefined,
  };
}

export function treeIndexForAction(
  snapshot: TreeSnapshot | OutlineSnapshot,
  actionId: UIKey,
  nodeId: UIKey | undefined,
): number | undefined {
  const itemId = treeItemIdForAction(snapshot, actionId, nodeId);
  if (itemId === undefined) return undefined;
  const index = snapshot.visibleItems.findIndex((item) => item.id === itemId);
  return index < 0 ? undefined : index;
}

export function treeItemIdForAction(
  snapshot: TreeSnapshot | OutlineSnapshot,
  actionId: UIKey,
  nodeId: UIKey | undefined,
): string | undefined {
  const candidate = String(actionId);
  const index = snapshot.visibleItems.findIndex(
    (item) => item.id === candidate || canonicalIdentifier(item.id) === candidate,
  );
  if (index >= 0) return snapshot.visibleItems[index]?.id;
  const nodeIndex = snapshot.visibleItems.findIndex(
    (item) =>
      (nodeId !== undefined && canonicalIdentifier(item.id) === String(nodeId)) ||
      canonicalIdentifier(`${item.id}:tree-toggle`) === candidate ||
      canonicalIdentifier(`${item.id}:tree-expand`) === candidate ||
      canonicalIdentifier(`${item.id}:tree-collapse`) === candidate,
  );
  if (nodeIndex >= 0) return snapshot.visibleItems[nodeIndex]?.id;
  const itemKeys = collectionItemKeys(snapshot.visibleItems.map((item) => item.id));
  for (let itemIndex = 0; itemIndex < snapshot.visibleItems.length; itemIndex += 1) {
    const item = snapshot.visibleItems[itemIndex];
    if (item === undefined) continue;
    for (const phase of ["select", "toggle", "expand", "collapse"] as const) {
      if (
        collectionActionMatches(
          String(actionId),
          nodeId,
          "tree-item",
          itemKeys[itemIndex],
          itemIndex,
          phase,
        )
      ) {
        return item.id;
      }
    }
  }
  return undefined;
}

export function approvalQueueInput(
  snapshot: ControllerSnapshot,
  context: UIActionContext,
): ControllerInput | undefined {
  if (!isApprovalQueueSnapshot(snapshot)) return undefined;
  const action = approvalActionForContext(snapshot, context.actionId);
  if (action === undefined) return undefined;
  const commandId =
    action.decision === "approved"
      ? "approval.approve"
      : action.decision === "rejected"
        ? "approval.reject"
        : "approval.defer";
  return {
    kind: "command",
    commandId,
    text: action.id,
    instanceToken: action.instanceToken,
  };
}

function approvalActionForContext(
  snapshot: ApprovalQueueSnapshot,
  actionId: string,
): ReturnType<typeof approvalActionForId> {
  const direct = approvalActionForId(snapshot, actionId);
  if (direct !== undefined) return direct;
  for (const request of snapshot.pending) {
    for (const decision of ["approved", "rejected", "deferred"] as const) {
      const rawActionId = approvalActionId(request, decision);
      if (matchesActionId(actionId, rawActionId)) {
        return approvalActionForId(snapshot, rawActionId);
      }
    }
  }
  return undefined;
}

export function toastQueueInput(
  snapshot: ControllerSnapshot,
  context: UIActionContext,
  options: ControllerActionOptions,
): ControllerInput | undefined {
  if (!isToastQueueSnapshot(snapshot)) return undefined;
  const actionIndex = options.index ?? toastQueueIndexForAction(snapshot, context.actionId);
  if (context.inputRoute === "pointer") {
    return {
      kind: "pointer",
      gesture: context.gesture ?? "activate",
      ...(actionIndex === undefined ? {} : { index: actionIndex }),
      ...(options.delta === undefined ? {} : { delta: options.delta }),
    };
  }
  if (context.inputRoute === "keyboard") {
    const stroke = context.sequence?.at(-1);
    const key = controllerKeyName(context.key ?? stroke?.key ?? "");
    if (actionIndex !== undefined && (key === "Enter" || key === " " || key === "Escape")) {
      return { kind: "command", commandId: "toast-queue.dismiss", index: actionIndex };
    }
    return {
      kind: "keyboard",
      key,
      modifiers: controllerModifiers(context.modifiers, stroke?.modifiers),
    };
  }
  return {
    kind: "command",
    commandId: options.commandId ?? context.commandId,
    ...(actionIndex === undefined ? {} : { index: actionIndex }),
    ...(options.delta === undefined ? {} : { amount: options.delta }),
    ...(options.text === undefined ? {} : { text: options.text }),
  };
}
