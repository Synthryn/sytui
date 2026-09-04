import type { ControllerInput, ControllerSnapshot, SelectionSnapshot } from "@sytui/controllers";
import type { UIActionContext, UIKey } from "@sytui/jsx";
import { collectionActionMatches } from "./collection-action-matching.ts";
import { isTableSelectionSnapshot, type TableSelectionSnapshot } from "./table-selection-types.ts";

export interface TableActionTarget {
  readonly rowIndex?: number;
  readonly rowId?: string;
  readonly columnIndex?: number;
  readonly columnId?: string;
  readonly cellColumnIndex?: number;
}

export function isTableSnapshot(snapshot: ControllerSnapshot): snapshot is TableSelectionSnapshot {
  return isSelectionSnapshot(snapshot) && isTableSelectionSnapshot(snapshot);
}

export function tableTargetForAction(
  snapshot: TableSelectionSnapshot,
  actionId: UIKey,
  nodeId: UIKey,
): TableActionTarget | undefined {
  for (let rowIndex = 0; rowIndex < snapshot.items.length; rowIndex += 1) {
    const row = snapshot.items[rowIndex];
    if (
      row !== undefined &&
      collectionActionMatches(String(actionId), nodeId, "table-row", row.id, rowIndex)
    ) {
      return { rowIndex, rowId: row.id };
    }
  }
  for (let columnIndex = 0; columnIndex < snapshot.columns.length; columnIndex += 1) {
    const column = snapshot.columns[columnIndex];
    if (
      column !== undefined &&
      collectionActionMatches(String(actionId), nodeId, "table-column", column.id, columnIndex)
    ) {
      return { columnIndex, columnId: column.id };
    }
  }
  for (let rowIndex = 0; rowIndex < snapshot.items.length; rowIndex += 1) {
    const row = snapshot.items[rowIndex];
    if (row === undefined) continue;
    for (let columnIndex = 0; columnIndex < snapshot.columns.length; columnIndex += 1) {
      const column = snapshot.columns[columnIndex];
      if (
        column !== undefined &&
        collectionActionMatches(
          String(actionId),
          nodeId,
          "table-cell",
          JSON.stringify([row.id, column.id]),
          rowIndex,
        )
      ) {
        return {
          rowIndex,
          rowId: row.id,
          columnIndex,
          columnId: column.id,
          cellColumnIndex: columnIndex,
        };
      }
    }
  }
  return undefined;
}

export function matchingSelectionSnapshot<Snapshot extends SelectionSnapshot>(
  snapshot: Snapshot,
  itemIds: readonly UIKey[],
): Snapshot | undefined {
  if (snapshot.items.length !== itemIds.length) return undefined;
  for (let index = 0; index < itemIds.length; index += 1) {
    if (snapshot.items[index]?.id !== String(itemIds[index])) return undefined;
  }
  return snapshot;
}

function isSelectionSnapshot(snapshot: ControllerSnapshot): snapshot is SelectionSnapshot {
  return "kind" in snapshot && snapshot.kind === "selection";
}

interface TableControllerActionOptions {
  readonly index?: number;
  readonly delta?: number;
  readonly text?: string;
  readonly commandId?: string;
}

/** Converts a table action before generic collection adapters see coordinates. */
export function tableControllerInput(
  snapshot: ControllerSnapshot,
  context: UIActionContext,
  options: TableControllerActionOptions,
  legacyIndex?: number,
): ControllerInput | undefined {
  if (!isTableSnapshot(snapshot)) return undefined;
  const target =
    tableTargetForAction(snapshot, context.actionId, context.nodeId) ??
    (legacyIndex === undefined ? undefined : { rowIndex: legacyIndex });
  if (context.inputRoute === "pointer") return tablePointerInput(context, options, target);
  if (context.inputRoute === "keyboard") return tableKeyboardInput(context, target);
  return tableCommandInput(context, options, target);
}

function tablePointerInput(
  context: UIActionContext,
  options: TableControllerActionOptions,
  target: TableActionTarget | undefined,
): ControllerInput {
  const pointer = context.pointer;
  const index = options.index ?? target?.rowIndex;
  const delta = tablePointerDelta(context, options);
  const commandId = options.commandId ?? context.commandId;
  return {
    kind: "pointer",
    commandId,
    gesture: context.gesture ?? "activate",
    ...(index === undefined ? {} : { index }),
    ...(target?.columnIndex === undefined ? {} : { column: target.columnIndex }),
    ...(target?.rowId === undefined ? {} : { itemId: target.rowId }),
    ...(target?.columnId === undefined ? {} : { targetId: target.columnId }),
    ...(delta === undefined ? {} : { delta }),
    ...(pointer === undefined
      ? {}
      : {
          phase: pointer.phase,
          modifiers: pointer.modifiers,
          ...(pointer.pointerId === undefined ? {} : { pointerId: pointer.pointerId }),
        }),
  };
}

function tablePointerDelta(
  context: UIActionContext,
  options: TableControllerActionOptions,
): number | undefined {
  if (context.gesture !== "scroll") return options.delta;
  if (options.delta !== undefined) return options.delta;
  const pointer = context.pointer;
  if (pointer === undefined) return undefined;
  if (pointer.axis !== undefined && pointer.axis !== "vertical") return undefined;
  if (pointer.deltaColumn !== undefined && Math.trunc(pointer.deltaColumn) !== 0) return undefined;
  const raw = pointer.deltaRow ?? pointer.dy;
  if (typeof raw !== "number" || !Number.isFinite(raw)) return undefined;
  const delta = Math.trunc(raw);
  return delta === 0 ? undefined : Math.min(65_536, Math.max(-65_536, delta));
}

function tableKeyboardInput(
  context: UIActionContext,
  target: TableActionTarget | undefined,
): ControllerInput | undefined {
  const key = context.key ?? context.sequence?.at(-1)?.key ?? "";
  if (!isActivationKey(key) || target === undefined) return undefined;
  if (target.cellColumnIndex !== undefined && target.rowId !== undefined) {
    return {
      kind: "command",
      commandId:
        context.commandId === "table.select-column" ? "table.select-column" : "table.select-cell",
      index: target.rowIndex,
      amount: target.cellColumnIndex,
      itemId: target.rowId,
      ...(target.columnId === undefined ? {} : { targetId: target.columnId }),
    };
  }
  if (target.columnIndex !== undefined) {
    return { kind: "command", commandId: "table.select-column", index: target.columnIndex };
  }
  if (target.rowIndex !== undefined) {
    return {
      kind: "command",
      commandId: "selection.select",
      index: target.rowIndex,
      ...(target.rowId === undefined ? {} : { itemId: target.rowId }),
    };
  }
  return undefined;
}

function tableCommandInput(
  context: UIActionContext,
  options: TableControllerActionOptions,
  target: TableActionTarget | undefined,
): ControllerInput {
  const rawCommandId = options.commandId ?? context.commandId;
  const commandId = tableCommandId(rawCommandId, target);
  const index = target?.columnIndex ?? options.index ?? target?.rowIndex;
  return {
    kind: "command",
    commandId,
    ...(index === undefined ? {} : { index }),
    ...(target?.cellColumnIndex === undefined
      ? {}
      : { amount: options.delta ?? target.cellColumnIndex }),
    ...(target?.rowId === undefined ? {} : { itemId: target.rowId }),
    ...(target?.columnId === undefined ? {} : { targetId: target.columnId }),
    ...(options.delta === undefined ? {} : { amount: options.delta }),
    ...(options.text === undefined ? {} : { text: options.text }),
  };
}

function tableCommandId(commandId: string, target: TableActionTarget | undefined): string {
  switch (commandId) {
    case "table.select":
      return "selection.select";
    case "table.select-cell":
    case "table.select-column":
    case "table.select-row":
    case "table.toggle":
    case "table.toggle-select":
      return commandId;
    default:
      return target?.rowIndex !== undefined || target?.columnIndex !== undefined
        ? "selection.select"
        : commandId;
  }
}

function isActivationKey(key: string): boolean {
  return key === "Enter" || key === "enter" || key === " " || key === "space";
}
