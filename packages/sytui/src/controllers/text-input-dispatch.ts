import { ControllerInputError, type ControllerDispatch, type ControllerResult } from "./shared.ts";
import { isDelete, type TextCommand } from "./text-input-commands.ts";
import type { TextInputSnapshot } from "./text-input.ts";
import { success } from "../runtime/result.ts";

export function textInputDispatchResult(
  commandId: string,
  before: TextInputSnapshot,
  snapshot: TextInputSnapshot,
): ControllerResult<ControllerDispatch<TextInputSnapshot>> {
  return success(
    Object.freeze({
      commandId,
      changed: snapshot !== before,
      activated: false,
      snapshot,
    }),
  );
}

export function isTextInputCommandBlocked(
  kind: TextCommand["kind"],
  disabled: boolean,
  readOnly: boolean,
): boolean {
  if (kind === "composition-cancel") return false;
  if (disabled) return true;
  return (
    readOnly &&
    (kind === "insert" ||
      kind === "paste" ||
      kind === "undo" ||
      kind === "redo" ||
      isDelete(kind) ||
      kind === "composition-start" ||
      kind === "composition-update" ||
      kind === "composition-end")
  );
}

export function textInputBooleanOption(value: unknown, name: string): boolean {
  if (value === undefined) return false;
  if (typeof value !== "boolean") throw new ControllerInputError(`${name} must be a boolean`);
  return value;
}
