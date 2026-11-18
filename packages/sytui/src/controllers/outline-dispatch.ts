import { invalidInput, type ControllerInput, type ControllerResult } from "./shared.ts";
import type { OutlineDispatch, OutlineReceipt, OutlineSnapshot } from "./outline-types.ts";
import { success, failure } from "../runtime/result.ts";

type CommandInput = Extract<ControllerInput, { readonly kind: "command" }>;

export interface OutlineCommandHost {
  readonly snapshot: OutlineSnapshot;
  readonly historyOwner: string;
  beginRename(itemId: string): ControllerResult<OutlineSnapshot>;
  cancelRename(): ControllerResult<OutlineReceipt>;
  commitRename(
    label?: string,
    expectedRevision?: bigint,
    owner?: string,
  ): ControllerResult<OutlineReceipt>;
  rename(
    itemId: string,
    label: string,
    expectedRevision?: bigint,
    owner?: string,
  ): ControllerResult<OutlineReceipt>;
  reorder(
    sourceId: string,
    targetId: string,
    position: "before" | "inside" | "after",
    expectedRevision?: bigint,
    owner?: string,
  ): ControllerResult<OutlineReceipt>;
  reparent(
    sourceId: string,
    parentId: string | null,
    index?: number,
    expectedRevision?: bigint,
    owner?: string,
  ): ControllerResult<OutlineReceipt>;
  indent(
    sourceId: string,
    expectedRevision?: bigint,
    owner?: string,
  ): ControllerResult<OutlineReceipt>;
  outdent(
    sourceId: string,
    expectedRevision?: bigint,
    owner?: string,
  ): ControllerResult<OutlineReceipt>;
  undo(owner?: string, expectedRevision?: bigint): ControllerResult<OutlineReceipt>;
  redo(owner?: string, expectedRevision?: bigint): ControllerResult<OutlineReceipt>;
}

function ownerFromInput(historyOwner: string, input: CommandInput): string {
  return input.owner ?? historyOwner;
}

export function dispatchOutlineCommand(
  host: OutlineCommandHost,
  input: CommandInput,
): ControllerResult<OutlineDispatch> {
  const commandId = input.commandId;
  if (typeof commandId !== "string")
    return invalidDispatch(String(commandId), "an outline command");
  const previousRevision = host.snapshot.revision;
  if (
    commandId === "outline.rename" ||
    commandId === "outline.rename.begin" ||
    commandId === "outline.rename.cancel" ||
    commandId === "outline.rename.commit"
  )
    return dispatchRenameCommand(host, input, previousRevision);
  if (commandId === "outline.reorder" || commandId === "outline.reparent")
    return dispatchMoveCommand(host, input, previousRevision);
  if (commandId === "outline.indent" || commandId === "outline.outdent")
    return dispatchIndentCommand(host, input, previousRevision);
  if (commandId === "outline.undo" || commandId === "outline.redo")
    return dispatchHistoryCommand(host, input, previousRevision);
  return invalidDispatch(commandId, "a supported outline command");
}

function dispatchRenameCommand(
  host: OutlineCommandHost,
  input: CommandInput,
  previousRevision: bigint,
): ControllerResult<OutlineDispatch> {
  const commandId = input.commandId;
  if (commandId === "outline.rename.begin") {
    return dispatchSnapshot(
      host,
      commandId,
      host.beginRename(input.itemId ?? input.targetId ?? input.sourceId ?? ""),
      previousRevision,
    );
  }
  if (commandId === "outline.rename.cancel")
    return dispatchReceipt(commandId, host.cancelRename(), host, previousRevision);
  if (commandId === "outline.rename.commit") {
    return dispatchReceipt(
      commandId,
      host.commitRename(
        input.text,
        input.expectedRevision ?? input.revision,
        ownerFromInput(host.historyOwner, input),
      ),
      host,
      previousRevision,
    );
  }
  const itemId = input.itemId ?? input.sourceId ?? host.snapshot.editing?.itemId;
  if (itemId === undefined) return invalidDispatch(commandId, "an item ID");
  return dispatchReceipt(
    commandId,
    host.rename(
      itemId,
      input.text ?? "",
      input.expectedRevision ?? input.revision,
      ownerFromInput(host.historyOwner, input),
    ),
    host,
    previousRevision,
  );
}

function dispatchMoveCommand(
  host: OutlineCommandHost,
  input: CommandInput,
  previousRevision: bigint,
): ControllerResult<OutlineDispatch> {
  const source = input.itemId ?? input.sourceId;
  if (source === undefined) return invalidDispatch(input.commandId, "an item ID");
  const expectedRevision = input.expectedRevision ?? input.revision;
  const owner = ownerFromInput(host.historyOwner, input);
  if (input.commandId === "outline.reparent") {
    return dispatchReceipt(
      input.commandId,
      host.reparent(
        source,
        input.dropTargetId ?? input.dropId ?? input.targetId ?? null,
        input.index ?? input.amount,
        expectedRevision,
        owner,
      ),
      host,
      previousRevision,
    );
  }
  const target = input.dropTargetId ?? input.dropId ?? input.targetId;
  if (target === undefined) return invalidDispatch(input.commandId, "a drop target ID");
  return dispatchReceipt(
    input.commandId,
    host.reorder(
      source,
      target,
      input.dropPosition ?? input.position ?? "after",
      expectedRevision,
      owner,
    ),
    host,
    previousRevision,
  );
}

function dispatchIndentCommand(
  host: OutlineCommandHost,
  input: CommandInput,
  previousRevision: bigint,
): ControllerResult<OutlineDispatch> {
  const source = input.itemId ?? input.sourceId;
  if (source === undefined) return invalidDispatch(input.commandId, "an item ID");
  const expectedRevision = input.expectedRevision ?? input.revision;
  const owner = ownerFromInput(host.historyOwner, input);
  const result =
    input.commandId === "outline.indent"
      ? host.indent(source, expectedRevision, owner)
      : host.outdent(source, expectedRevision, owner);
  return dispatchReceipt(input.commandId, result, host, previousRevision);
}

function dispatchHistoryCommand(
  host: OutlineCommandHost,
  input: CommandInput,
  previousRevision: bigint,
): ControllerResult<OutlineDispatch> {
  const owner = ownerFromInput(host.historyOwner, input);
  const expectedRevision = input.expectedRevision ?? input.revision;
  const result =
    input.commandId === "outline.undo"
      ? host.undo(owner, expectedRevision)
      : host.redo(owner, expectedRevision);
  return dispatchReceipt(input.commandId, result, host, previousRevision);
}

export function dispatchReceipt(
  commandId: string,
  result: ControllerResult<OutlineReceipt>,
  host: Pick<OutlineCommandHost, "snapshot">,
  previousRevision?: bigint,
): ControllerResult<OutlineDispatch> {
  if (!result.ok) return result;
  return success(
    Object.freeze({
      commandId,
      changed: receiptChanged(result.value, previousRevision),
      activated: false,
      snapshot: host.snapshot,
      receipt: result.value,
    }),
  );
}

function receiptChanged(receipt: OutlineReceipt, previousRevision: bigint | undefined): boolean {
  if (previousRevision === undefined) {
    return receipt.status === "committed" || receipt.status === "applied";
  }
  return "revision" in receipt && receipt.revision !== previousRevision;
}

function dispatchSnapshot(
  host: Pick<OutlineCommandHost, "snapshot">,
  commandId: string,
  result: ControllerResult<OutlineSnapshot>,
  previousRevision?: bigint,
): ControllerResult<OutlineDispatch> {
  if (!result.ok) return result;
  return success(
    Object.freeze({
      commandId,
      changed:
        previousRevision === undefined
          ? result.value.revision !== host.snapshot.revision
          : result.value.revision !== previousRevision,
      activated: false,
      snapshot: result.value,
    }),
  );
}

function invalidDispatch(commandId: string, expected: string): ControllerResult<OutlineDispatch> {
  return failure(invalidInput("outline.dispatch", commandId, expected));
}
