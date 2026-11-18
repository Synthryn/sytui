import { invalidInput, type ControllerInput, type ControllerResult } from "./shared.ts";
import type {
  OutlineDispatch,
  OutlineDropPosition,
  OutlineReceipt,
  OutlineSnapshot,
} from "./outline-types.ts";
import { success, failure } from "../runtime/result.ts";

export interface OutlineCapturedPointer {
  readonly pointerId: number;
  readonly itemId: string;
}

interface OutlineDragHost {
  readonly snapshot: OutlineSnapshot;
  readonly historyOwner: string;
  getCapturedPointer(): OutlineCapturedPointer | null;
  setCapturedPointer(pointer: OutlineCapturedPointer | null): void;
  commitCaptureSnapshot(capturedPointerId: number | null): ControllerResult<OutlineSnapshot>;
  validDropTarget(targetId: string): boolean;
  reorder(
    sourceId: string,
    targetId: string,
    position: OutlineDropPosition,
    expectedRevision?: bigint,
  ): ControllerResult<OutlineReceipt>;
}

export function dispatchOutlineDrag(
  host: OutlineDragHost,
  input: Extract<ControllerInput, { readonly kind: "pointer" }>,
  dispatchReceipt: (
    commandId: string,
    result: ControllerResult<OutlineReceipt>,
    previousRevision: bigint,
  ) => ControllerResult<OutlineDispatch>,
): ControllerResult<OutlineDispatch> {
  const pointerId = input.pointerId;
  if (pointerId === undefined || !Number.isSafeInteger(pointerId) || pointerId < 0) {
    return invalidDrag("a bounded pointer ID");
  }
  if (input.phase === "press") return press(host, input, pointerId);
  if (input.phase === "cancel") return cancel(host, pointerId);
  const captured = host.getCapturedPointer();
  if (captured === null || captured.pointerId !== pointerId) {
    return invalidDrag("a captured pointer ID");
  }
  const target = input.dropTargetId ?? input.dropId ?? input.targetId;
  if (input.phase === "move") return move(host, input, pointerId, captured, target);
  if (input.phase !== "release") return invalidDrag("move, release, or cancel");
  host.setCapturedPointer(null);
  const released = captureDispatch(host, "released", pointerId, captured.itemId, target);
  if (!released.ok) return released;
  if (target === undefined || !host.validDropTarget(target)) return released;
  const receipt = host.reorder(
    captured.itemId,
    target,
    input.dropPosition ?? "after",
    input.expectedRevision ?? input.revision,
  );
  return dispatchReceipt("outline.reorder", receipt, released.value.snapshot.revision);
}

function press(
  host: OutlineDragHost,
  input: Extract<ControllerInput, { readonly kind: "pointer" }>,
  pointerId: number,
): ControllerResult<OutlineDispatch> {
  const captured = host.getCapturedPointer();
  if (captured !== null) {
    return invalidDrag("the pointer currently owning capture");
  }
  const itemId = input.itemId ?? input.sourceId ?? input.targetId;
  if (itemId === undefined || !host.validDropTarget(itemId)) {
    return invalidDrag("an existing source item ID");
  }
  host.setCapturedPointer(Object.freeze({ pointerId, itemId }));
  return captureDispatch(host, "captured", pointerId, itemId);
}

function cancel(host: OutlineDragHost, pointerId: number): ControllerResult<OutlineDispatch> {
  const captured = host.getCapturedPointer();
  if (captured === null || captured.pointerId !== pointerId) {
    return captureDispatch(host, "cancelled", pointerId, null);
  }
  host.setCapturedPointer(null);
  return captureDispatch(host, "cancelled", pointerId, captured.itemId);
}

function move(
  host: OutlineDragHost,
  input: Extract<ControllerInput, { readonly kind: "pointer" }>,
  pointerId: number,
  captured: OutlineCapturedPointer,
  target: string | undefined,
): ControllerResult<OutlineDispatch> {
  if (target !== undefined && !host.validDropTarget(target)) {
    return invalidDrag("an enabled drop target ID");
  }
  if (input.dropPosition !== undefined && !validDropPosition(input.dropPosition)) {
    return invalidDrag("before, inside, or after");
  }
  return captureDispatch(host, "moved", pointerId, captured.itemId, target);
}

function captureDispatch(
  host: OutlineDragHost,
  status: "captured" | "moved" | "released" | "cancelled",
  pointerId: number,
  itemId: string | null,
  targetId?: string,
): ControllerResult<OutlineDispatch> {
  const previousCapturedPointerId = host.snapshot.capturedPointerId;
  const capturedPointerId = host.getCapturedPointer()?.pointerId ?? null;
  let snapshot = host.snapshot;
  if (snapshot.capturedPointerId !== capturedPointerId) {
    const committed = host.commitCaptureSnapshot(capturedPointerId);
    if (!committed.ok) return committed;
    snapshot = committed.value;
  }
  const receipt = Object.freeze({
    kind: "capture" as const,
    status,
    pointerId,
    itemId,
    ...(targetId === undefined ? {} : { targetId }),
  });
  return successDispatch(snapshot, receipt, previousCapturedPointerId !== capturedPointerId);
}

function successDispatch(
  snapshot: OutlineSnapshot,
  receipt: Extract<OutlineReceipt, { readonly kind: "capture" }>,
  changed: boolean,
): ControllerResult<OutlineDispatch> {
  return success(
    Object.freeze({
      commandId: "outline.drag",
      changed,
      activated: false,
      snapshot,
      receipt,
    }),
  );
}

function invalidDrag(expected: string): ControllerResult<OutlineDispatch> {
  return failure(invalidInput("outline.drag", "invalid", expected));
}

function validDropPosition(value: string): value is OutlineDropPosition {
  return value === "before" || value === "inside" || value === "after";
}
