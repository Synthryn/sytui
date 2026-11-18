import {
  ControllerBase,
  ControllerInputError,
  failure,
  invalidInput,
  isFiniteInteger,
  success,
  type ControllerInput,
  type ControllerResult,
} from "./shared.ts";
import {
  describeTreeCause,
  readTreeRows,
  sameSnapshotContent,
  selectedIdsFromItems,
  updateTreeItem,
  validateTreeItems,
} from "./tree-model.ts";
import {
  TreeController,
  type TreeControllerItem,
  type TreeItemState,
  type TreeControllerOptions,
  type TreeVisibleRows,
} from "./tree.ts";
import {
  containsDescendant,
  findItem,
  findLocation,
  insertItem,
  isValidDropTarget,
  removeItem,
  retainSelectedIds,
} from "./outline-model.ts";
import {
  clearedEditingSnapshot,
  capturedOutlineSnapshot,
  historyState,
  outlineNoopReceipt,
  retainEditing,
  revisionConflict,
  toOutlineSnapshot,
  validateLabel,
  validateMutationOwner,
  validateOwner,
  type OutlineHistoryState,
} from "./outline-snapshot.ts";
import {
  MAX_OUTLINE_HISTORY,
  type OutlineControllerOptions,
  type OutlineDispatch,
  type OutlineDropPosition,
  type OutlineMutationName,
  type OutlineReceipt,
  type OutlineSnapshot,
} from "./outline-types.ts";
import { dispatchOutlineCommand, dispatchReceipt } from "./outline-dispatch.ts";
import { dispatchOutlineDrag, type OutlineCapturedPointer } from "./outline-drag.ts";
import { omitUndefinedFor } from "../runtime/optional.ts";

interface HistoryEntry {
  readonly before: OutlineHistoryState;
  readonly after: OutlineHistoryState;
  readonly owner: string;
}

/** A controlled tree with optional, policy-free structural editing receipts. */
export class OutlineController extends ControllerBase<OutlineSnapshot> {
  readonly #maxHistory: number;
  readonly historyOwner: string;
  #undoStack: HistoryEntry[] = [];
  #redoStack: HistoryEntry[] = [];
  #capturedPointer: { readonly pointerId: number; readonly itemId: string } | null = null;

  constructor(options: OutlineControllerOptions) {
    if (options === null || typeof options !== "object") {
      throw new ControllerInputError("outline options must be an object");
    }
    const treeOptions = omitUndefinedFor<TreeControllerOptions>({
      items: options.items,
      activeId: options.activeId,
      selectedId: options.selectedId,
      selectedIds: options.selectedIds,
      selectionMode: options.selectionMode,
    });
    const tree = new TreeController(treeOptions);
    const maxHistory = options.maxHistory ?? MAX_OUTLINE_HISTORY;
    const historyOwner = options.historyOwner ?? "outline";
    if (!isFiniteInteger(maxHistory) || maxHistory < 0 || maxHistory > MAX_OUTLINE_HISTORY) {
      throw new ControllerInputError("maxHistory must be a bounded non-negative integer");
    }
    validateOwner(historyOwner);
    super(toOutlineSnapshot(tree.snapshot, null, false, false, historyOwner, null));
    this.#maxHistory = maxHistory;
    this.historyOwner = historyOwner;
  }

  setItems(items: readonly TreeControllerItem[]): ControllerResult<OutlineSnapshot> {
    const active = this.active("outline.set-items");
    if (!active.ok) return active;
    try {
      const normalized = validateTreeItems(items);
      const retainedIds = retainSelectedIds(normalized, this.snapshot.selectedIds);
      const selectedIds = retainedIds.length === 0 ? selectedIdsFromItems(normalized) : retainedIds;
      const capturedPointer =
        this.#capturedPointer !== null &&
        isValidDropTarget(normalized, this.#capturedPointer.itemId)
          ? this.#capturedPointer
          : null;
      const tree = new TreeController(
        omitUndefinedFor<TreeControllerOptions>({
          items: normalized,
          activeId: this.snapshot.activeId ?? undefined,
          selectedIds,
          selectionMode: this.snapshot.selectionMode,
        }),
      );
      const next = toOutlineSnapshot(
        tree.snapshot,
        retainEditing(this.snapshot.editing, normalized),
        false,
        false,
        this.historyOwner,
        capturedPointer?.pointerId ?? null,
        this.nextRevision(),
      );
      const historyWasPresent = this.#undoStack.length > 0 || this.#redoStack.length > 0;
      this.#capturedPointer = capturedPointer;
      this.#undoStack = [];
      this.#redoStack = [];
      if (
        sameSnapshotContent(this.snapshot, next) &&
        !historyWasPresent &&
        this.snapshot.canUndo === next.canUndo &&
        this.snapshot.canRedo === next.canRedo &&
        this.snapshot.editing === next.editing &&
        this.snapshot.capturedPointerId === next.capturedPointerId
      ) {
        return success(this.snapshot);
      }
      return this.commit(next);
    } catch (cause: unknown) {
      return failure(
        invalidInput("outline.set-items", describeTreeCause(cause), "bounded unique outline items"),
      );
    }
  }

  setSelectionMode(mode: "single" | "multiple"): ControllerResult<OutlineSnapshot> {
    const active = this.active("outline.set-selection-mode");
    if (!active.ok) return active;
    const tree = this.treeProjection();
    const result = tree.setSelectionMode(mode);
    if (!result.ok) return result;
    return this.commitTreeSnapshot(result.value, "outline.set-selection-mode");
  }

  setSelectedIds(selectedIds: readonly string[]): ControllerResult<OutlineSnapshot> {
    const active = this.active("outline.set-selection");
    if (!active.ok) return active;
    const tree = this.treeProjection();
    const result = tree.setSelectedIds(selectedIds);
    if (!result.ok) return result;
    return this.commitTreeSnapshot(result.value, "outline.set-selection");
  }

  focus(itemId: string): ControllerResult<OutlineSnapshot> {
    const active = this.active("outline.focus");
    if (!active.ok) return active;
    const tree = this.treeProjection();
    const result = tree.focus(itemId);
    if (!result.ok) return result;
    return this.commitTreeSnapshot(result.value, "outline.focus");
  }

  readRows(start: number, limit: number): ControllerResult<TreeVisibleRows> {
    const active = this.active("outline.read-rows");
    if (!active.ok) return active;
    return readTreeRows(this.snapshot, start, limit, "outline.read-rows");
  }

  readVisibleRows(start: number, limit: number): ControllerResult<TreeVisibleRows> {
    const active = this.active("outline.read-rows");
    if (!active.ok) return active;
    return readTreeRows(this.snapshot, start, limit, "outline.read-rows");
  }

  setItemState(
    itemId: string,
    state: TreeItemState,
    error?: string,
  ): ControllerResult<OutlineSnapshot> {
    const active = this.active("outline.set-item-state");
    if (!active.ok) return active;
    const tree = this.treeProjection();
    const result = tree.setItemState(itemId, state, error);
    if (!result.ok) return result;
    return this.setItems(result.value.items);
  }

  setLoading(itemId: string): ControllerResult<OutlineSnapshot> {
    return this.setItemState(itemId, "loading");
  }

  setError(itemId: string, error: string): ControllerResult<OutlineSnapshot> {
    return this.setItemState(itemId, "error", error);
  }

  setChildren(
    itemId: string,
    children: readonly TreeControllerItem[],
  ): ControllerResult<OutlineSnapshot> {
    const active = this.active("outline.set-children");
    if (!active.ok) return active;
    const tree = this.treeProjection();
    const result = tree.setChildren(itemId, children);
    if (!result.ok) return result;
    return this.setItems(result.value.items);
  }

  beginRename(itemId: string): ControllerResult<OutlineSnapshot> {
    const active = this.active("outline.rename.begin");
    if (!active.ok) return active;
    const item = findItem(this.snapshot.items, itemId);
    if (item === undefined || item.disabled === true) {
      return failure(invalidInput("outline.rename.begin", itemId, "an enabled outline item ID"));
    }
    const revision = this.nextRevision();
    const next = toOutlineSnapshot(
      this.snapshot,
      Object.freeze({ itemId, draft: item.label, revision }),
      this.snapshot.canUndo,
      this.snapshot.canRedo,
      this.historyOwner,
      this.#capturedPointer?.pointerId ?? null,
      revision,
    );
    return this.commit(next);
  }

  rename(
    itemId: string,
    label: string,
    expectedRevision?: bigint,
    owner = this.historyOwner,
  ): ControllerResult<OutlineReceipt> {
    const active = this.active("outline.rename");
    if (!active.ok) return active;
    const ownerResult = validateMutationOwner(owner, "outline.rename");
    if (!ownerResult.ok) return ownerResult;
    owner = ownerResult.value;
    const conflict = revisionConflict(this.snapshot.revision, expectedRevision, "rename", itemId);
    if (conflict !== undefined) return success(conflict);
    const text = validateLabel(label, "outline.rename");
    if (!text.ok) return text;
    const item = findItem(this.snapshot.items, itemId);
    if (item === undefined || item.disabled === true) {
      return failure(invalidInput("outline.rename", itemId, "an enabled outline item ID"));
    }
    if (item.label === label) {
      return success(
        Object.freeze({
          kind: "rename" as const,
          status: "committed" as const,
          itemId,
          previousLabel: item.label,
          label,
          revision: this.snapshot.revision,
          owner,
        }),
      );
    }
    const updated = updateTreeItem(this.snapshot.items, itemId, (current) =>
      Object.freeze({ ...current, label }),
    );
    if (!updated.changed)
      return failure(invalidInput("outline.rename", itemId, "an existing item ID"));
    const committed = this.commitDocument(updated.items, owner, "outline.rename");
    if (!committed.ok) return committed;
    return success(
      Object.freeze({
        kind: "rename" as const,
        status: "committed" as const,
        itemId,
        previousLabel: item.label,
        label,
        revision: this.snapshot.revision,
        owner,
      }),
    );
  }

  commitRename(
    label = this.snapshot.editing?.draft ?? "",
    expectedRevision = this.snapshot.editing?.revision,
    owner = this.historyOwner,
  ): ControllerResult<OutlineReceipt> {
    const active = this.active("outline.rename.commit");
    if (!active.ok) return active;
    const editing = this.snapshot.editing;
    if (editing === null) {
      return failure(invalidInput("outline.rename.commit", "none", "an active rename"));
    }
    const conflict = revisionConflict(
      this.snapshot.revision,
      expectedRevision,
      "rename",
      editing.itemId,
    );
    if (conflict !== undefined) {
      this.commit(
        clearedEditingSnapshot(
          this.snapshot,
          this.historyOwner,
          this.#capturedPointer?.pointerId ?? null,
          this.nextRevision(),
        ),
      );
      return success(conflict);
    }
    const renamed = this.rename(editing.itemId, label, expectedRevision, owner);
    if (!renamed.ok) return renamed;
    if (this.snapshot.editing !== null) {
      const committed = this.commit(
        clearedEditingSnapshot(
          this.snapshot,
          this.historyOwner,
          this.#capturedPointer?.pointerId ?? null,
          this.nextRevision(),
        ),
      );
      if (!committed.ok) return committed;
      return success(Object.freeze({ ...renamed.value, revision: committed.value.revision }));
    }
    return renamed;
  }

  cancelRename(): ControllerResult<OutlineReceipt> {
    const active = this.active("outline.rename.cancel");
    if (!active.ok) return active;
    const itemId = this.snapshot.editing?.itemId ?? null;
    if (itemId === null) {
      return success(
        Object.freeze({
          kind: "cancel",
          status: "cancelled",
          itemId: null,
          revision: this.snapshot.revision,
        }),
      );
    }
    const next = toOutlineSnapshot(
      this.snapshot,
      null,
      this.snapshot.canUndo,
      this.snapshot.canRedo,
      this.historyOwner,
      this.#capturedPointer?.pointerId ?? null,
      this.nextRevision(),
    );
    const committed = this.commit(next);
    if (!committed.ok) return committed;
    return success(
      Object.freeze({
        kind: "cancel",
        status: "cancelled",
        itemId,
        revision: committed.value.revision,
      }),
    );
  }

  reorder(
    sourceId: string,
    targetId: string,
    position: OutlineDropPosition = "after",
    expectedRevision?: bigint,
    owner = this.historyOwner,
  ): ControllerResult<OutlineReceipt> {
    return this.applyMove("reorder", sourceId, targetId, position, expectedRevision, owner);
  }

  reparent(
    sourceId: string,
    parentId: string | null,
    index?: number,
    expectedRevision?: bigint,
    owner = this.historyOwner,
  ): ControllerResult<OutlineReceipt> {
    const active = this.active("outline.reparent");
    if (!active.ok) return active;
    const ownerResult = validateMutationOwner(owner, "outline.reparent");
    if (!ownerResult.ok) return ownerResult;
    owner = ownerResult.value;
    const conflict = revisionConflict(
      this.snapshot.revision,
      expectedRevision,
      "reparent",
      sourceId,
    );
    if (conflict !== undefined) return success(conflict);
    const source = findLocation(this.snapshot.items, sourceId);
    if (source === undefined || source.item.disabled === true) {
      return failure(invalidInput("outline.reparent", sourceId, "an enabled outline item ID"));
    }
    if (parentId !== null && (parentId === sourceId || containsDescendant(source.item, parentId))) {
      return failure(
        invalidInput("outline.reparent", parentId ?? "none", "a non-descendant parent ID"),
      );
    }
    if (parentId !== null) {
      const parent = findItem(this.snapshot.items, parentId);
      if (parent === undefined || parent.disabled === true) {
        return failure(invalidInput("outline.reparent", parentId, "an enabled parent ID"));
      }
    }
    if (index !== undefined && (!isFiniteInteger(index) || index < 0 || index > 65_536)) {
      return failure(
        invalidInput("outline.reparent", String(index), "a bounded non-negative child index"),
      );
    }
    const removed = removeItem(this.snapshot.items, sourceId);
    if (removed.removed === undefined)
      return failure(invalidInput("outline.reparent", sourceId, "an existing item ID"));
    const inserted = insertItem(
      removed.items,
      parentId,
      index ?? Number.MAX_SAFE_INTEGER,
      removed.removed,
    );
    if (!inserted.changed)
      return failure(invalidInput("outline.reparent", parentId ?? "root", "a valid parent"));
    return this.finishMove("reparent", sourceId, parentId, "inside", inserted.items, owner);
  }

  indent(
    sourceId: string,
    expectedRevision?: bigint,
    owner = this.historyOwner,
  ): ControllerResult<OutlineReceipt> {
    const active = this.active("outline.indent");
    if (!active.ok) return active;
    const ownerResult = validateMutationOwner(owner, "outline.indent");
    if (!ownerResult.ok) return ownerResult;
    owner = ownerResult.value;
    const conflict = revisionConflict(this.snapshot.revision, expectedRevision, "indent", sourceId);
    if (conflict !== undefined) return success(conflict);
    const source = findLocation(this.snapshot.items, sourceId);
    if (source === undefined || source.item.disabled === true) {
      return failure(invalidInput("outline.indent", sourceId, "an enabled outline item ID"));
    }
    if (source.index === 0)
      return success(this.noopReceipt("indent", sourceId, null, "inside", owner));
    const siblings =
      source.parentId === null
        ? this.snapshot.items
        : findItem(this.snapshot.items, source.parentId)?.children;
    const previous = siblings?.[source.index - 1];
    if (previous === undefined || previous.disabled === true) {
      return success(this.noopReceipt("indent", sourceId, null, "inside", owner));
    }
    const removed = removeItem(this.snapshot.items, sourceId);
    if (removed.removed === undefined)
      return failure(invalidInput("outline.indent", sourceId, "an existing item ID"));
    const inserted = insertItem(
      removed.items,
      previous.id,
      Number.MAX_SAFE_INTEGER,
      removed.removed,
    );
    return inserted.changed
      ? this.finishMove("indent", sourceId, previous.id, "inside", inserted.items, owner)
      : success(this.noopReceipt("indent", sourceId, previous.id, "inside", owner));
  }

  outdent(
    sourceId: string,
    expectedRevision?: bigint,
    owner = this.historyOwner,
  ): ControllerResult<OutlineReceipt> {
    const active = this.active("outline.outdent");
    if (!active.ok) return active;
    const ownerResult = validateMutationOwner(owner, "outline.outdent");
    if (!ownerResult.ok) return ownerResult;
    owner = ownerResult.value;
    const conflict = revisionConflict(
      this.snapshot.revision,
      expectedRevision,
      "outdent",
      sourceId,
    );
    if (conflict !== undefined) return success(conflict);
    const source = findLocation(this.snapshot.items, sourceId);
    if (source === undefined || source.item.disabled === true) {
      return failure(invalidInput("outline.outdent", sourceId, "an enabled outline item ID"));
    }
    if (source.parentId === null)
      return success(this.noopReceipt("outdent", sourceId, null, "after", owner));
    const parent = findLocation(this.snapshot.items, source.parentId);
    if (parent === undefined)
      return success(this.noopReceipt("outdent", sourceId, source.parentId, "after", owner));
    const removed = removeItem(this.snapshot.items, sourceId);
    if (removed.removed === undefined)
      return failure(invalidInput("outline.outdent", sourceId, "an existing item ID"));
    const inserted = insertItem(removed.items, parent.parentId, parent.index + 1, removed.removed);
    return inserted.changed
      ? this.finishMove("outdent", sourceId, parent.parentId, "after", inserted.items, owner)
      : success(this.noopReceipt("outdent", sourceId, parent.parentId, "after", owner));
  }

  undo(owner = this.historyOwner, expectedRevision?: bigint): ControllerResult<OutlineReceipt> {
    const active = this.active("outline.undo");
    if (!active.ok) return active;
    const ownerResult = validateMutationOwner(owner, "outline.undo");
    if (!ownerResult.ok) return ownerResult;
    owner = ownerResult.value;
    const conflict = revisionConflict(this.snapshot.revision, expectedRevision, "undo");
    if (conflict !== undefined) return success(conflict);
    const entry = this.#undoStack.at(-1);
    if (entry === undefined)
      return success(
        Object.freeze({ kind: "undo", status: "empty", owner, revision: this.snapshot.revision }),
      );
    if (entry.owner !== owner) {
      return success(
        Object.freeze({
          kind: "undo",
          status: "owner-mismatch",
          owner,
          historyOwner: entry.owner,
          revision: this.snapshot.revision,
        }),
      );
    }
    const committed = this.restoreHistory(entry.before, this.#undoStack.length > 1, true);
    if (!committed.ok) return committed;
    this.#undoStack.pop();
    this.#redoStack.push(entry);
    return success(
      Object.freeze({ kind: "undo", status: "applied", owner, revision: committed.value.revision }),
    );
  }

  redo(owner = this.historyOwner, expectedRevision?: bigint): ControllerResult<OutlineReceipt> {
    const active = this.active("outline.redo");
    if (!active.ok) return active;
    const ownerResult = validateMutationOwner(owner, "outline.redo");
    if (!ownerResult.ok) return ownerResult;
    owner = ownerResult.value;
    const conflict = revisionConflict(this.snapshot.revision, expectedRevision, "redo");
    if (conflict !== undefined) return success(conflict);
    const entry = this.#redoStack.at(-1);
    if (entry === undefined)
      return success(
        Object.freeze({ kind: "redo", status: "empty", owner, revision: this.snapshot.revision }),
      );
    if (entry.owner !== owner) {
      return success(
        Object.freeze({
          kind: "redo",
          status: "owner-mismatch",
          owner,
          historyOwner: entry.owner,
          revision: this.snapshot.revision,
        }),
      );
    }
    const committed = this.restoreHistory(entry.after, true, this.#redoStack.length > 1);
    if (!committed.ok) return committed;
    this.#redoStack.pop();
    this.#undoStack.push(entry);
    return success(
      Object.freeze({ kind: "redo", status: "applied", owner, revision: committed.value.revision }),
    );
  }

  dispatch(input: ControllerInput): ControllerResult<OutlineDispatch> {
    const active = this.active("outline.dispatch");
    if (!active.ok) return active;
    if (input.kind === "command" && input.commandId.startsWith("outline.")) {
      return dispatchOutlineCommand(this, input);
    }
    if (input.kind === "pointer" && input.gesture === "drag") {
      return dispatchOutlineDrag(
        {
          snapshot: this.snapshot,
          historyOwner: this.historyOwner,
          getCapturedPointer: () => this.#capturedPointer,
          setCapturedPointer: (pointer: OutlineCapturedPointer | null) => {
            this.#capturedPointer = pointer;
          },
          commitCaptureSnapshot: (capturedPointerId) =>
            this.commit(
              capturedOutlineSnapshot(this.snapshot, this.historyOwner, capturedPointerId),
            ),
          validDropTarget: (targetId) => isValidDropTarget(this.snapshot.items, targetId),
          reorder: (sourceId, targetId, position, expectedRevision) =>
            this.reorder(sourceId, targetId, position, expectedRevision),
        },
        input,
        (commandId, result, previousRevision) =>
          dispatchReceipt(commandId, result, this, previousRevision),
      );
    }
    return this.dispatchTreeInput(input);
  }

  override dispose(): ControllerResult<null> {
    this.#capturedPointer = null;
    this.#undoStack = [];
    this.#redoStack = [];
    return super.dispose();
  }

  private dispatchTreeInput(input: ControllerInput): ControllerResult<OutlineDispatch> {
    const tree = this.treeProjection();
    const result = tree.dispatch(input);
    if (!result.ok) return result;
    if (!result.value.changed) {
      return success(
        Object.freeze({
          commandId: result.value.commandId,
          changed: false,
          activated: result.value.activated,
          snapshot: this.snapshot,
        }),
      );
    }
    const next = toOutlineSnapshot(
      result.value.snapshot,
      this.snapshot.editing,
      this.snapshot.canUndo,
      this.snapshot.canRedo,
      this.historyOwner,
      this.#capturedPointer?.pointerId ?? null,
      this.nextRevision(),
    );
    const committed = this.commit(next);
    if (!committed.ok) return committed;
    return success(
      Object.freeze({
        commandId: result.value.commandId,
        changed: true,
        activated: result.value.activated,
        snapshot: committed.value,
      }),
    );
  }

  private treeProjection(): TreeController {
    return new TreeController(
      omitUndefinedFor<TreeControllerOptions>({
        items: this.snapshot.items,
        activeId: this.snapshot.activeId ?? undefined,
        selectedIds: this.snapshot.selectedIds,
        selectionMode: this.snapshot.selectionMode,
      }),
    );
  }

  private commitTreeSnapshot(
    snapshot: TreeController["snapshot"],
    operation: string,
  ): ControllerResult<OutlineSnapshot> {
    const next = toOutlineSnapshot(
      snapshot,
      this.snapshot.editing,
      this.snapshot.canUndo,
      this.snapshot.canRedo,
      this.historyOwner,
      this.#capturedPointer?.pointerId ?? null,
      this.nextRevision(),
    );
    if (sameSnapshotContent(this.snapshot, next)) return success(this.snapshot);
    const committed = this.commit(next);
    if (!committed.ok)
      return failure(invalidInput(operation, committed.error.code, "an active outline"));
    return committed;
  }

  private applyMove(
    operation: "reorder",
    sourceId: string,
    targetId: string,
    position: OutlineDropPosition,
    expectedRevision: bigint | undefined,
    owner: string,
  ): ControllerResult<OutlineReceipt> {
    const active = this.active("outline.reorder");
    if (!active.ok) return active;
    const ownerResult = validateMutationOwner(owner, "outline.reorder");
    if (!ownerResult.ok) return ownerResult;
    owner = ownerResult.value;
    const conflict = revisionConflict(
      this.snapshot.revision,
      expectedRevision,
      operation,
      sourceId,
    );
    if (conflict !== undefined) return success(conflict);
    if (position !== "before" && position !== "inside" && position !== "after") {
      return failure(invalidInput("outline.reorder", position, "before, inside, or after"));
    }
    const source = findLocation(this.snapshot.items, sourceId);
    const target = findLocation(this.snapshot.items, targetId);
    if (source === undefined || source.item.disabled === true)
      return failure(invalidInput("outline.reorder", sourceId, "an enabled source ID"));
    if (target === undefined || target.item.disabled === true)
      return failure(invalidInput("outline.reorder", targetId, "an enabled target ID"));
    if (sourceId === targetId || containsDescendant(source.item, targetId)) {
      return success(this.noopReceipt(operation, sourceId, targetId, position, owner));
    }
    const removed = removeItem(this.snapshot.items, sourceId);
    if (removed.removed === undefined)
      return failure(invalidInput("outline.reorder", sourceId, "an existing source ID"));
    const currentTarget = findLocation(removed.items, targetId);
    if (currentTarget === undefined)
      return failure(invalidInput("outline.reorder", targetId, "an existing target ID"));
    const parentId = position === "inside" ? targetId : currentTarget.parentId;
    const insertionIndex =
      position === "after"
        ? currentTarget.index + 1
        : position === "before"
          ? currentTarget.index
          : Number.MAX_SAFE_INTEGER;
    const inserted = insertItem(removed.items, parentId, insertionIndex, removed.removed);
    if (!inserted.changed)
      return success(this.noopReceipt(operation, sourceId, targetId, position, owner));
    return this.finishMove(operation, sourceId, targetId, position, inserted.items, owner);
  }

  private finishMove(
    operation: OutlineMutationName,
    sourceId: string,
    targetId: string | null,
    position: OutlineDropPosition,
    items: readonly TreeControllerItem[],
    owner: string,
  ): ControllerResult<OutlineReceipt> {
    const previousRevision = this.snapshot.revision;
    const committed = this.commitDocument(items, owner, `outline.${operation}`);
    if (!committed.ok) return committed;
    if (committed.value.revision === previousRevision) {
      return success(this.noopReceipt(operation, sourceId, targetId, position, owner));
    }
    return success(
      Object.freeze({
        kind: operation,
        status: "committed" as const,
        sourceId,
        targetId,
        position,
        revision: committed.value.revision,
        owner,
      }),
    );
  }

  private noopReceipt(
    kind: OutlineMutationName,
    sourceId: string,
    targetId: string | null,
    position: OutlineDropPosition,
    owner: string,
  ): OutlineReceipt {
    return outlineNoopReceipt(kind, sourceId, targetId, position, owner, this.snapshot.revision);
  }

  private commitDocument(
    items: readonly TreeControllerItem[],
    owner: string,
    operation: string,
  ): ControllerResult<OutlineSnapshot> {
    try {
      const normalized = validateTreeItems(items);
      const before = historyState(this.snapshot);
      const tree = new TreeController(
        omitUndefinedFor<TreeControllerOptions>({
          items: normalized,
          activeId: this.snapshot.activeId ?? undefined,
          selectedIds: retainSelectedIds(normalized, this.snapshot.selectedIds),
          selectionMode: this.snapshot.selectionMode,
        }),
      );
      const next = toOutlineSnapshot(
        tree.snapshot,
        null,
        this.#maxHistory > 0,
        false,
        this.historyOwner,
        this.#capturedPointer?.pointerId ?? null,
        this.nextRevision(),
      );
      if (sameSnapshotContent(this.snapshot, next)) return success(this.snapshot);
      const committed = this.commit(next);
      if (!committed.ok) return committed;
      const entry: HistoryEntry = Object.freeze({
        before,
        after: historyState(committed.value),
        owner,
      });
      if (this.#maxHistory > 0) {
        this.#undoStack.push(entry);
        while (this.#undoStack.length > this.#maxHistory) this.#undoStack.shift();
      }
      this.#redoStack = [];
      return success(committed.value);
    } catch (cause: unknown) {
      return failure(
        invalidInput(operation, describeTreeCause(cause), "a bounded valid outline mutation"),
      );
    }
  }

  private restoreHistory(
    state: OutlineHistoryState,
    canUndo: boolean,
    canRedo: boolean,
  ): ControllerResult<OutlineSnapshot> {
    const tree = new TreeController(
      omitUndefinedFor<TreeControllerOptions>({
        items: state.items,
        activeId: state.activeId ?? undefined,
        selectedIds: state.selectedIds,
        selectionMode: this.snapshot.selectionMode,
      }),
    );
    return this.commit(
      toOutlineSnapshot(
        tree.snapshot,
        null,
        canUndo,
        canRedo,
        this.historyOwner,
        this.#capturedPointer?.pointerId ?? null,
        this.nextRevision(),
      ),
    );
  }
}
