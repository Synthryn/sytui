import type { UIActionContext } from "@sytui/jsx";
import { tableControllerInput } from "./table-controller-target.ts";
import {
  approvalQueueInput,
  controllerInputTarget,
  structuredToolPartActionInput,
  toastQueueInput,
  type ControllerInputTarget,
} from "./controllers-adapters.ts";
import type {
  Controller,
  ControllerDispatch,
  ControllerInput,
  ControllerResult,
  ControllerSnapshot,
  ControllerActionOptions,
} from "./controllers-models.ts";
import {
  isSelectionOrTreeSnapshot,
  isSelectionSnapshot,
  isTreeSnapshot,
} from "./controllers-snapshots.ts";
import {
  controllerKeyName,
  controllerModifiers,
  isActivationKey,
  pointerDeltaForContext,
} from "./controllers-validation.ts";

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
  const tableInput = tableControllerInput(snapshot, context, options, target.actionIndex);
  if (tableInput !== undefined) return tableInput;
  if (context.inputRoute === "pointer") {
    return pointerControllerInput(context, options, target);
  }
  if (context.inputRoute === "keyboard") {
    return keyboardControllerInput(snapshot, context, options, target);
  }
  return commandControllerInput(snapshot, context, options, target);
}

function pointerControllerInput(
  context: UIActionContext,
  options: ControllerActionOptions,
  target: ControllerInputTarget,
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
    ...(target.treeItemId === undefined || draggingTarget !== undefined
      ? {}
      : { itemId: target.treeItemId }),
    ...(draggingTarget === undefined ? {} : { dropTargetId: draggingTarget }),
    ...(pointerDelta === undefined ? {} : { delta: pointerDelta }),
    ...(pointer === undefined
      ? {}
      : {
          phase: pointer.phase,
          column: pointer.x,
          row: pointer.y,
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
      target.actionIndex,
    ),
    ...(commandId === "context-menu.open" ? { sourceId: context.nodeId } : {}),
    ...(target.treeItemId === undefined ? {} : { itemId: target.treeItemId }),
    ...(target.actionIndex === undefined ? {} : { index: target.actionIndex }),
    ...(options.delta === undefined ? {} : { amount: options.delta }),
    ...(options.text === undefined ? {} : { text: options.text }),
    ...(options.column === undefined ? {} : { column: options.column }),
    ...(options.row === undefined ? {} : { row: options.row }),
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
    default:
      if (isSelectionSnapshot(snapshot) && actionIndex !== undefined) return "selection.select";
      if (isTreeSnapshot(snapshot) && actionIndex !== undefined && !commandId.startsWith("tree.")) {
        return "tree.select";
      }
      return commandId;
  }
}
