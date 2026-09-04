import {
  AgentStreamController,
  ClipboardCapability,
  createClipboardCapability,
  createSynchronousClipboardAdapter,
  copyDocumentInputToClipboard,
  copyTextInputToClipboard,
  cutDocumentInputToClipboard,
  cutTextInputToClipboard,
  DEFAULT_CLIPBOARD_MAX_BYTES,
  DEFAULT_CLIPBOARD_TIMEOUT_MS,
  MAX_CLIPBOARD_BYTES,
  MAX_CLIPBOARD_TIMEOUT_MS,
  pasteDocumentInputFromClipboard,
  pasteTextInputFromClipboard,
  StructuredToolPartController,
  structuredToolPartActionForId,
  approvalActionId,
  approvalActionForId,
  ApprovalQueueController,
  questionActionForId,
  questionActionId,
  questionCustomInputActionId,
  questionCustomInputCancelActionId,
  questionOptionActionId,
  QuestionQueueController,
  type ApprovalQueueSnapshot,
  ComboboxController,
  type ComboboxControllerOptions,
  type ComboboxSnapshot,
  ContextMenuController,
  type ContextMenuControllerOptions,
  type ContextMenuSnapshot,
  DialogController,
  OutlineController,
  DocumentEditorController,
  DocumentEditorInputController,
  ListController,
  MenuController,
  type SelectionControllerOptions,
  SelectionController,
  TableController,
  TabsController,
  type TabsActivationMode,
  type TabsControllerOptions,
  TranscriptController,
  TranscriptSearchController,
  TextInputController,
  ToastQueueController,
  TreeController,
  VirtualizationController,
  type Controller,
  type ControllerDispatch,
  type ControllerInput,
  type ControllerResult,
  type ControllerSnapshot,
  type ClipboardCapabilityOptions,
  type ClipboardError,
  type ClipboardErrorCode,
  type ClipboardOperationContext,
  type ClipboardOperationOptions,
  type ClipboardPermission,
  type ClipboardPrivacy,
  type ClipboardPrivacyPolicy,
  type ClipboardReadReceipt,
  type ClipboardResult,
  type ClipboardRoute,
  type SynchronousClipboardAdapter,
  type ClipboardTextAdapter,
  type ClipboardTextReader,
  type ClipboardTextSanitization,
  type ClipboardTextWriter,
  type ClipboardWriteReceipt,
  type AgentStreamControllerOptions,
  type AgentStreamEntry,
  type AgentStreamEntryKind,
  type AgentStreamEntryStatus,
  type AgentStreamPatch,
  type AgentStreamSnapshot,
  type AgentStreamUpdate,
  type StructuredToolPart,
  type StructuredToolPartAction,
  type StructuredToolPartActionKind,
  type StructuredToolPartCommandId,
  type StructuredToolPartControllerOptions,
  type StructuredToolPartPatch,
  type StructuredToolPartSnapshot,
  type StructuredToolPartStatus,
  type ApprovalDecision,
  type ApprovalQueueOptions,
  type ApprovalRecord,
  type ApprovalRequest,
  type ApprovalRequestSnapshot,
  type ApprovalRisk,
  type QuestionAction,
  type QuestionActionKind,
  type QuestionAnswer,
  type QuestionCommandId,
  type QuestionCommandInput,
  type QuestionControllerInput,
  type QuestionHistoryEntry,
  type QuestionOption,
  type QuestionPrompt,
  type QuestionPromptSnapshot,
  type QuestionQueueOptions,
  type QuestionQueueSnapshot,
  type QuestionRecord,
  type QuestionRequest,
  type QuestionRequestSnapshot,
  type QuestionResolution,
  type DialogSnapshot,
  type DocumentEdit,
  type DocumentEditBatch,
  type DocumentEditorControllerOptions,
  type DocumentEditorInputClipboardWriter,
  type DocumentEditorInputControllerOptions,
  type DocumentEditorInputDispatch,
  type DocumentEditorInputSnapshot,
  type DocumentEditorOptions,
  type DocumentExpectation,
  MAX_TREE_DEPTH,
  MAX_TREE_READ_ROWS,
  MAX_OUTLINE_HISTORY,
  MAX_OUTLINE_OWNER_LENGTH,
  type TreeControllerItem,
  type TreeItemState,
  type TreeLoadState,
  type TreeControllerOptions,
  type SelectionSnapshot,
  type TextInputSnapshot,
  type ToastQueueControllerOptions,
  type ToastQueueItem,
  type ToastQueueSnapshot,
  type ToastQueueTone,
  type TranscriptSnapshot,
  type TranscriptActionDescriptor,
  type TranscriptActionId,
  type TranscriptSearchControllerOptions,
  type TranscriptSearchLimitReason,
  type TranscriptSearchMatch,
  type TranscriptSearchOptions,
  type TranscriptSearchOptionsPatch,
  type TranscriptSearchResult,
  type TranscriptSearchSnapshot,
  type TreeSnapshot,
  type TreeVisibleItem,
  type TreeVisibleRows,
  type OutlineControllerOptions,
  type OutlineDispatch,
  type OutlineDropPosition,
  type OutlineEditing,
  type OutlineReceipt,
  type OutlineSnapshot,
  type VirtualizationSnapshot,
} from "@sytui/controllers";
import type { UIActionContext, UIKey } from "@sytui/jsx";
import { collectionItemKeys } from "./component-utils.ts";
import { collectionActionMatches } from "./collection-action-matching.ts";
import { isTableSnapshot, tableTargetForAction } from "./table-controller-target.ts";

const UINT64_MAX = 18_446_744_073_709_551_615n;
const DECIMAL_IDENTIFIER = /^(?:0|[1-9][0-9]*)$/u;
const MAX_DERIVED_POINTER_DELTA = 65_536;
const CONTROLLER_KEY_ALIASES: Readonly<Record<string, string>> = Object.freeze({
  arrowdown: "ArrowDown",
  arrowleft: "ArrowLeft",
  arrowright: "ArrowRight",
  arrowup: "ArrowUp",
  backspace: "Backspace",
  del: "Delete",
  delete: "Delete",
  end: "End",
  enter: "Enter",
  escape: "Escape",
  esc: "Escape",
  home: "Home",
  insert: "Insert",
  left: "ArrowLeft",
  pagedown: "PageDown",
  pageup: "PageUp",
  right: "ArrowRight",
  space: " ",
  tab: "Tab",
  up: "ArrowUp",
  down: "ArrowDown",
});

interface PointerActionMetadata {
  readonly axis?: unknown;
  readonly deltaRow?: unknown;
  readonly deltaColumn?: unknown;
  readonly dy?: unknown;
}

export {
  AgentStreamController,
  ClipboardCapability,
  createClipboardCapability,
  createSynchronousClipboardAdapter,
  copyDocumentInputToClipboard,
  copyTextInputToClipboard,
  cutDocumentInputToClipboard,
  cutTextInputToClipboard,
  DEFAULT_CLIPBOARD_MAX_BYTES,
  DEFAULT_CLIPBOARD_TIMEOUT_MS,
  MAX_CLIPBOARD_BYTES,
  MAX_CLIPBOARD_TIMEOUT_MS,
  pasteDocumentInputFromClipboard,
  pasteTextInputFromClipboard,
  StructuredToolPartController,
  structuredToolPartActionForId,
  ApprovalQueueController,
  questionActionForId,
  questionActionId,
  questionCustomInputActionId,
  questionCustomInputCancelActionId,
  questionOptionActionId,
  QuestionQueueController,
  ComboboxController,
  ContextMenuController,
  DialogController,
  DocumentEditorController,
  DocumentEditorInputController,
  ListController,
  MenuController,
  SelectionController,
  TableController,
  TabsController,
  TranscriptController,
  TranscriptSearchController,
  TextInputController,
  ToastQueueController,
  TreeController,
  OutlineController,
  VirtualizationController,
};
export { MAX_TREE_DEPTH, MAX_TREE_READ_ROWS, MAX_OUTLINE_HISTORY, MAX_OUTLINE_OWNER_LENGTH };
export type {
  ClipboardCapabilityOptions,
  ClipboardError,
  ClipboardErrorCode,
  ClipboardOperationContext,
  ClipboardOperationOptions,
  ClipboardPermission,
  ClipboardPrivacy,
  ClipboardPrivacyPolicy,
  ClipboardReadReceipt,
  ClipboardRoute,
  SynchronousClipboardAdapter,
  ClipboardResult,
  ClipboardTextAdapter,
  ClipboardTextReader,
  ClipboardTextSanitization,
  ClipboardTextWriter,
  ClipboardWriteReceipt,
  AgentStreamControllerOptions,
  AgentStreamEntry,
  AgentStreamEntryKind,
  AgentStreamEntryStatus,
  AgentStreamPatch,
  AgentStreamSnapshot,
  AgentStreamUpdate,
  StructuredToolPart,
  StructuredToolPartAction,
  StructuredToolPartActionKind,
  StructuredToolPartCommandId,
  StructuredToolPartControllerOptions,
  StructuredToolPartPatch,
  StructuredToolPartSnapshot,
  StructuredToolPartStatus,
  ApprovalDecision,
  ApprovalQueueOptions,
  ApprovalQueueSnapshot,
  ApprovalRecord,
  ApprovalRequest,
  ApprovalRequestSnapshot,
  ApprovalRisk,
  QuestionAction,
  QuestionActionKind,
  QuestionAnswer,
  QuestionCommandId,
  QuestionCommandInput,
  QuestionControllerInput,
  QuestionHistoryEntry,
  QuestionOption,
  QuestionPrompt,
  QuestionPromptSnapshot,
  QuestionQueueOptions,
  QuestionQueueSnapshot,
  QuestionRecord,
  QuestionRequest,
  QuestionRequestSnapshot,
  QuestionResolution,
  Controller,
  ControllerDispatch,
  ControllerInput,
  ControllerResult,
  ControllerSnapshot,
  ComboboxControllerOptions,
  ComboboxSnapshot,
  ContextMenuControllerOptions,
  ContextMenuSnapshot,
  DialogSnapshot,
  DocumentEdit,
  DocumentEditBatch,
  DocumentEditorControllerOptions,
  DocumentEditorInputClipboardWriter,
  DocumentEditorInputControllerOptions,
  DocumentEditorInputDispatch,
  DocumentEditorInputSnapshot,
  DocumentEditorOptions,
  DocumentExpectation,
  SelectionControllerOptions,
  SelectionSnapshot,
  TabsActivationMode,
  TabsControllerOptions,
  TextInputSnapshot,
  ToastQueueControllerOptions,
  ToastQueueItem,
  ToastQueueSnapshot,
  ToastQueueTone,
  TranscriptSnapshot,
  TranscriptActionDescriptor,
  TranscriptActionId,
  TranscriptSearchControllerOptions,
  TranscriptSearchLimitReason,
  TranscriptSearchMatch,
  TranscriptSearchOptions,
  TranscriptSearchOptionsPatch,
  TranscriptSearchResult,
  TranscriptSearchSnapshot,
  TreeControllerItem,
  TreeItemState,
  TreeLoadState,
  TreeControllerOptions,
  TreeSnapshot,
  TreeVisibleItem,
  TreeVisibleRows,
  OutlineControllerOptions,
  OutlineDispatch,
  OutlineDropPosition,
  OutlineEditing,
  OutlineReceipt,
  OutlineSnapshot,
  VirtualizationSnapshot,
};

/** Optional data needed when an action targets one item in a controller. */
export interface ControllerActionOptions {
  readonly index?: number;
  readonly delta?: number;
  readonly text?: string;
  /** Optional terminal-cell coordinates for programmatic surface invocation. */
  readonly column?: number;
  readonly row?: number;
  /** Optional override for a controller command when a binding uses a custom ID. */
  readonly commandId?: string;
}

/**
 * Converts a registry action into the controller input contract. The renderer
 * remains unaware of controllers; applications can use this at the action
 * boundary and re-render from the controller snapshot.
 */
export function dispatchControllerAction<State extends ControllerSnapshot>(
  controller: Controller<State>,
  context: UIActionContext,
  options: ControllerActionOptions = {},
): ControllerResult<ControllerDispatch<State>> {
  const structuredToolPartInput = structuredToolPartActionInput(controller.snapshot, context);
  return controller.dispatch(
    structuredToolPartInput ?? controllerInput(controller.snapshot, context, options),
  );
}

function structuredToolPartActionInput(
  snapshot: ControllerSnapshot,
  context: UIActionContext,
): ControllerInput | undefined {
  if (!isStructuredToolPartSnapshot(snapshot)) return undefined;
  const action = structuredToolPartActionForId(snapshot, context.actionId);
  if (action === undefined || action.commandId !== context.commandId) return undefined;
  return { kind: "command", commandId: action.commandId, text: action.partId };
}

function isStructuredToolPartSnapshot(
  snapshot: ControllerSnapshot,
): snapshot is StructuredToolPartSnapshot {
  return "kind" in snapshot && snapshot.kind === "structured-tool-parts";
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

export { matchingSelectionSnapshot } from "./table-controller-target.ts";

function controllerInput(
  snapshot: ControllerSnapshot,
  context: UIActionContext,
  options: ControllerActionOptions,
): ControllerInput {
  const approvalInput = approvalQueueInput(snapshot, context);
  if (approvalInput !== undefined) return approvalInput;
  const queueInput = toastQueueInput(snapshot, context, options);
  if (queueInput !== undefined) return queueInput;
  const target = controllerInputTarget(snapshot, context, options);
  if (context.inputRoute === "pointer") {
    return pointerControllerInput(context, options, target, isTableSnapshot(snapshot));
  }
  if (context.inputRoute === "keyboard") {
    return keyboardControllerInput(snapshot, context, options, target);
  }
  return commandControllerInput(snapshot, context, options, target);
}

interface ControllerInputTarget {
  readonly actionIndex: number | undefined;
  readonly treeItemId: string | undefined;
  readonly tableRowId: string | undefined;
  readonly tableColumnId: string | undefined;
  readonly tableColumnIndex: number | undefined;
  readonly tableCellColumnIndex: number | undefined;
}

function controllerInputTarget(
  snapshot: ControllerSnapshot,
  context: UIActionContext,
  options: ControllerActionOptions,
): ControllerInputTarget {
  const tableTarget = isTableSnapshot(snapshot)
    ? tableTargetForAction(snapshot, context.actionId, context.nodeId)
    : undefined;
  const selectionIndex = isSelectionSnapshot(snapshot)
    ? selectionIndexForAction(snapshot, context.actionId, context.nodeId)
    : undefined;
  const treeIndex = isTreeSnapshot(snapshot)
    ? treeIndexForAction(snapshot, context.actionId, context.nodeId)
    : undefined;
  return {
    actionIndex: options.index ?? tableTarget?.rowIndex ?? selectionIndex ?? treeIndex,
    treeItemId: isTreeSnapshot(snapshot)
      ? treeItemIdForAction(snapshot, context.actionId, context.nodeId)
      : undefined,
    tableRowId: tableTarget?.rowId,
    tableColumnId: tableTarget?.columnId,
    tableColumnIndex: tableTarget?.columnIndex,
    tableCellColumnIndex: tableTarget?.cellColumnIndex,
  };
}

function pointerControllerInput(
  context: UIActionContext,
  options: ControllerActionOptions,
  target: ControllerInputTarget,
  tableInput = false,
): ControllerInput {
  const pointerDelta = pointerDeltaForContext(context, options);
  const pointer = context.pointer;
  const dragging = context.gesture === "drag";
  const draggingTarget =
    dragging && pointer?.phase !== "press" && pointer?.phase !== "cancel"
      ? target.treeItemId
      : undefined;
  const commandId = options.commandId ?? context.commandId;
  return {
    kind: "pointer",
    commandId,
    gesture: context.gesture ?? "activate",
    ...(commandId === "context-menu.open" ? { sourceId: context.nodeId } : {}),
    ...(target.actionIndex === undefined ? {} : { index: target.actionIndex }),
    ...(target.tableColumnIndex === undefined ? {} : { column: target.tableColumnIndex }),
    ...(target.tableRowId === undefined ? {} : { itemId: target.tableRowId }),
    ...(target.tableColumnId === undefined ? {} : { targetId: target.tableColumnId }),
    ...(target.treeItemId === undefined || draggingTarget !== undefined
      ? {}
      : { itemId: target.treeItemId }),
    ...(draggingTarget === undefined ? {} : { dropTargetId: draggingTarget }),
    ...(pointerDelta === undefined ? {} : { delta: pointerDelta }),
    ...(pointer === undefined
      ? {}
      : {
          phase: pointer.phase,
          ...(!tableInput && target.tableColumnIndex === undefined ? { column: pointer.x } : {}),
          ...(!tableInput && target.tableRowId === undefined ? { row: pointer.y } : {}),
          modifiers: pointer.modifiers,
          ...(pointer.pointerId === undefined ? {} : { pointerId: pointer.pointerId }),
        }),
  };
}

function keyboardControllerInput(
  snapshot: ControllerSnapshot,
  context: UIActionContext,
  options: ControllerActionOptions,
  target: ControllerInputTarget,
): ControllerInput {
  const stroke = context.sequence?.at(-1);
  const key = controllerKeyName(context.key ?? stroke?.key ?? "");
  const modifiers = controllerModifiers(context.modifiers, stroke?.modifiers);
  const commandId = options.commandId ?? context.commandId;
  if (
    commandId === "context-menu.open" &&
    (key === "ContextMenu" || (key === "F10" && modifiers?.includes("shift") === true))
  ) {
    return { kind: "command", commandId, sourceId: context.nodeId };
  }
  if (
    isActivationKey(key) &&
    target.tableCellColumnIndex !== undefined &&
    target.tableRowId !== undefined
  ) {
    return {
      kind: "command",
      commandId:
        context.commandId === "table.select-column" ? "table.select-column" : "table.select-cell",
      index: target.actionIndex,
      amount: target.tableCellColumnIndex,
      itemId: target.tableRowId,
      ...(target.tableColumnId === undefined ? {} : { targetId: target.tableColumnId }),
    };
  }
  if (isActivationKey(key) && target.tableColumnIndex !== undefined) {
    return {
      kind: "command",
      commandId: "table.select-column",
      index: target.tableColumnIndex,
    };
  }
  if (
    isSelectionOrTreeSnapshot(snapshot) &&
    target.actionIndex !== undefined &&
    isActivationKey(key)
  ) {
    return {
      kind: "command",
      commandId:
        context.commandId === "menu.submenu.open" || context.commandId === "menu.submenu.close"
          ? context.commandId
          : isTreeSnapshot(snapshot)
            ? "tree.select"
            : "selection.select",
      index: target.actionIndex,
      ...(target.treeItemId === undefined ? {} : { itemId: target.treeItemId }),
    };
  }
  return {
    kind: "keyboard",
    key,
    modifiers,
  };
}

function commandControllerInput(
  snapshot: ControllerSnapshot,
  context: UIActionContext,
  options: ControllerActionOptions,
  target: ControllerInputTarget,
): ControllerInput {
  const commandId = controllerCommandId(
    options.commandId ?? context.commandId,
    snapshot,
    target.actionIndex,
  );
  return {
    kind: "command",
    commandId: controllerCommandId(
      options.commandId ?? context.commandId,
      snapshot,
      target.actionIndex ?? target.tableColumnIndex,
    ),
    ...(commandId === "context-menu.open" ? { sourceId: context.nodeId } : {}),
    ...(target.tableColumnIndex === undefined
      ? target.actionIndex === undefined
        ? {}
        : { index: target.actionIndex }
      : { index: target.tableColumnIndex }),
    ...(target.tableCellColumnIndex === undefined
      ? {}
      : { amount: options.delta ?? target.tableCellColumnIndex }),
    ...(target.tableRowId === undefined ? {} : { itemId: target.tableRowId }),
    ...(target.tableColumnId === undefined ? {} : { targetId: target.tableColumnId }),
    ...(target.treeItemId === undefined ? {} : { itemId: target.treeItemId }),
    ...(options.delta === undefined ? {} : { amount: options.delta }),
    ...(options.text === undefined ? {} : { text: options.text }),
    ...(options.column === undefined ? {} : { column: options.column }),
    ...(options.row === undefined ? {} : { row: options.row }),
  };
}

function pointerDeltaForContext(
  context: UIActionContext,
  options: ControllerActionOptions,
): number | undefined {
  if (context.gesture !== "scroll") return options.delta;
  const metadata = verticalPointerMetadata(context);
  if (metadata === null) return undefined;
  if (options.delta !== undefined) return options.delta;
  return derivedPointerDelta(metadata);
}

function verticalPointerMetadata(
  context: UIActionContext,
): PointerActionMetadata | null | undefined {
  const candidate = (context as UIActionContext & { readonly pointer?: unknown }).pointer;
  if (candidate === undefined) return undefined;
  if (typeof candidate !== "object" || candidate === null || Array.isArray(candidate)) {
    return null;
  }
  const metadata = candidate as PointerActionMetadata;
  if (metadata.axis !== undefined && metadata.axis !== "vertical") return null;
  if (metadata.deltaColumn !== undefined) {
    if (typeof metadata.deltaColumn !== "number" || !Number.isFinite(metadata.deltaColumn)) {
      return null;
    }
    if (Math.trunc(metadata.deltaColumn) !== 0) return null;
  }
  return metadata;
}

function derivedPointerDelta(metadata: PointerActionMetadata | undefined): number | undefined {
  if (metadata === undefined) return undefined;
  const raw = metadata.deltaRow ?? metadata.dy;
  if (typeof raw !== "number" || !Number.isFinite(raw)) return undefined;
  const delta = Math.trunc(raw);
  if (delta === 0) return undefined;
  return Math.min(MAX_DERIVED_POINTER_DELTA, Math.max(-MAX_DERIVED_POINTER_DELTA, delta));
}

function approvalQueueInput(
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

function isApprovalQueueSnapshot(snapshot: ControllerSnapshot): snapshot is ApprovalQueueSnapshot {
  return "kind" in snapshot && (snapshot as { readonly kind?: unknown }).kind === "approval-queue";
}

function toastQueueInput(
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

function controllerCommandId(
  commandId: string,
  snapshot: ControllerSnapshot,
  actionIndex: number | undefined,
): string {
  switch (commandId) {
    case "tabs.select":
    case "list.select":
    case "table.select":
      return "selection.select";
    case "table.select-cell":
    case "table.select-column":
    case "table.select-row":
    case "table.toggle":
    case "table.toggle-select":
      return commandId;
    default:
      if (isSelectionSnapshot(snapshot) && actionIndex !== undefined) return "selection.select";
      if (isTreeSnapshot(snapshot) && actionIndex !== undefined && !commandId.startsWith("tree.")) {
        return "tree.select";
      }
      return commandId;
  }
}

function isSelectionSnapshot(snapshot: ControllerSnapshot): snapshot is SelectionSnapshot {
  return "kind" in snapshot && snapshot.kind === "selection";
}

function isSelectionOrTreeSnapshot(
  snapshot: ControllerSnapshot,
): snapshot is SelectionSnapshot | TreeSnapshot | OutlineSnapshot {
  return isSelectionSnapshot(snapshot) || isTreeSnapshot(snapshot);
}

function isTreeSnapshot(snapshot: ControllerSnapshot): snapshot is TreeSnapshot | OutlineSnapshot {
  return "kind" in snapshot && (snapshot.kind === "tree" || snapshot.kind === "outline");
}

function isToastQueueSnapshot(snapshot: ControllerSnapshot): snapshot is ToastQueueSnapshot {
  return "kind" in snapshot && snapshot.kind === "toast-queue";
}

function treeIndexForAction(
  snapshot: TreeSnapshot | OutlineSnapshot,
  actionId: UIKey,
  nodeId: UIKey | undefined,
): number | undefined {
  const itemId = treeItemIdForAction(snapshot, actionId, nodeId);
  if (itemId === undefined) return undefined;
  const index = snapshot.visibleItems.findIndex((item) => item.id === itemId);
  return index < 0 ? undefined : index;
}

function treeItemIdForAction(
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

function isActivationKey(key: string): boolean {
  return key === "Enter" || key === "enter" || key === " " || key === "space";
}

function controllerKeyName(key: string): string {
  return CONTROLLER_KEY_ALIASES[key.toLowerCase()] ?? key;
}

function controllerModifiers(
  contextModifiers: UIActionContext["modifiers"],
  sequenceModifiers: readonly ("alt" | "control" | "meta" | "shift")[] | undefined,
): readonly ("alt" | "control" | "meta" | "shift")[] | undefined {
  return contextModifiers === undefined || contextModifiers.length === 0
    ? (sequenceModifiers ?? contextModifiers)
    : contextModifiers;
}

function matchesActionId(received: string, raw: string): boolean {
  return received === raw || received === canonicalIdentifier(raw);
}

/** Match the canonical action IDs emitted by the scene projector. */
function canonicalIdentifier(value: string): string {
  if (DECIMAL_IDENTIFIER.test(value)) return String(BigInt(value));
  let hash = 14_695_981_039_346_656_037n;
  for (let index = 0; index < value.length; index += 1) {
    hash ^= BigInt(value.charCodeAt(index));
    hash = (hash * 1_099_511_628_211n) & UINT64_MAX;
  }
  return String(hash === 0n || hash === 1n ? 2n : hash);
}
