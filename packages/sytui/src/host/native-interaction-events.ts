import { unreachable } from "../runtime/unreachable.ts";
import type { InteractionError, InteractionResult } from "../core/interaction-shared.ts";
import type { InputInteractionReceipt } from "./interaction-host.ts";
import type {
  InputControlEvent,
  InputKeyEvent,
  InputMouseEvent,
  InputEvent,
  InputReplyEvent,
  InputResizeEvent,
} from "./input-types.ts";
import type { SemanticEvent, SemanticEventTarget } from "./event-decoder.ts";

const MAX_NATIVE_POINTER_ID = 0x7fffffff;

function routeError(
  code: InteractionError["code"],
  operation: string,
  expected: string,
  received: string,
  remedy: string,
): InteractionError {
  return Object.freeze({
    code,
    operation,
    expected: Object.freeze([expected]),
    received: Object.freeze([received]),
    remedy,
    severity: "error" as const,
    redacted: true as const,
  });
}

function failure<Value>(error: InteractionError): InteractionResult<Value> {
  return Object.freeze({ ok: false as const, error });
}

function success<Value>(value: Value): InteractionResult<Value> {
  return Object.freeze({ ok: true as const, value });
}

function pointerId(value: bigint): number {
  if (value < 0n || value > BigInt(MAX_NATIVE_POINTER_ID))
    throw new RangeError("native pointer identifier exceeds the TypeScript route bound");
  return Number(value);
}

function signedDelta(value: number): -1 | 0 | 1 {
  return value < 0 ? -1 : value > 0 ? 1 : 0;
}

function nativeKeyEvent(
  event: Extract<SemanticEvent, { readonly kind: "key" }>,
  routeGeneration: string,
): InputKeyEvent {
  const controlPrefix = "Control-";
  const controlKey =
    event.key.startsWith(controlPrefix) && event.key.length > controlPrefix.length
      ? event.key.slice(controlPrefix.length)
      : null;
  return Object.freeze({
    type: "key",
    key: controlKey ?? event.key,
    modifiers: Object.freeze([
      ...(controlKey === null && !event.modifiers.includes("control") ? [] : ["ctrl" as const]),
      ...event.modifiers
        .filter((modifier) => modifier !== "control")
        .map((modifier) => (modifier === "shift" ? "shift" : modifier)),
    ]),
    eventType: event.phase,
    ...(event.text === null ? {} : { text: event.text }),
    routeGeneration,
  });
}

function nativeMouseEvent(
  event: Extract<SemanticEvent, { readonly kind: "pointer" }>,
  routeGeneration: string,
): InputMouseEvent {
  return Object.freeze({
    type: "mouse",
    action: event.phase,
    button: event.button,
    column: event.column,
    row: event.row,
    delta: signedDelta(event.deltaRow),
    deltaColumn: signedDelta(event.deltaColumn),
    modifiers: Object.freeze(
      event.modifiers.map((modifier) => (modifier === "control" ? "ctrl" : modifier)),
    ),
    pointerId: pointerId(event.pointer),
    device: "unknown",
    isPrimary: true,
    contactCount: 1,
    contactPolicy: "single-primary",
    routeGeneration,
  });
}

function nativeFocusEvent(
  event: Extract<SemanticEvent, { readonly kind: "focus" }>,
  routeGeneration: string,
): InputEvent {
  return Object.freeze({ type: "focus", focused: event.focused, routeGeneration });
}

function nativeResizeEvent(
  event: Extract<SemanticEvent, { readonly kind: "resize" }>,
  routeGeneration: string,
): InputResizeEvent {
  return Object.freeze({
    type: "resize",
    columns: event.columns,
    rows: event.rows,
    routeGeneration,
  });
}

export function nativeInputEvent(event: SemanticEvent, routeGeneration: string): InputEvent {
  switch (event.kind) {
    case "key":
      return nativeKeyEvent(event, routeGeneration);
    case "pointer":
      return nativeMouseEvent(event, routeGeneration);
    case "focus":
      return nativeFocusEvent(event, routeGeneration);
    case "resize":
      return nativeResizeEvent(event, routeGeneration);
    case "command":
      return Object.freeze({
        type: "control",
        kind: "c0",
        command: `${event.command}:${event.outcome}`,
        recognized: event.outcome === "accepted",
        routeGeneration,
      } satisfies InputControlEvent);
    case "diagnostic":
      return Object.freeze({
        type: "reply",
        kind: "osc",
        command: event.code,
        payload: event.detail,
        routeGeneration,
      } satisfies InputReplyEvent);
    case "lifecycle":
      return Object.freeze({
        type: "reply",
        kind: "osc",
        command: `lifecycle:${event.outcome}`,
        payload: event.detail ?? "",
        routeGeneration,
      } satisfies InputReplyEvent);
    default:
      return unreachable(event);
  }
}

export function compareReceiptTarget(
  receipt: InputInteractionReceipt,
  target: SemanticEventTarget | null,
): InteractionResult<InputInteractionReceipt> {
  // Pointer capture intentionally keeps dispatching to the captured target
  // even when current native geometry reports another target.
  if (target === null || receipt.targetId === target.node || receipt.pointer?.captured === true)
    return success(receipt);
  return failure(
    routeError(
      "interaction-target-invalid",
      "interaction.native.route",
      `TypeScript route target ${target.node.toString(10)}`,
      receipt.targetId?.toString(10) ?? "none",
      "discard stale native target evidence and publish the current geometry",
    ),
  );
}
