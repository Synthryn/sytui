import { unreachable } from "./runtime/unreachable.ts";
import type { SytuiApp, SytuiInteractionReceipt, SytuiStepReceipt } from "./index.ts";
import { adaptInputTextCompositionFields } from "./input-composition-fields.ts";
import { adaptKeyboardUnhandledReason } from "./keyboard-unhandled-reason.ts";
import { adaptInputMouseEvent, type MouseFieldAdapters } from "./input-mouse-fields.ts";
import { adaptCommandInvocation, requiredReceiptString } from "./receipt-boundary-identity.ts";
import { adaptErrorTextArray, canonicalErrorRemedy } from "./receipt-boundary-errors.ts";
import {
  adaptInputModifiers,
  adaptNodeIdArray,
  nullableAdapt,
  nullableNodeId,
  optionalField,
  pointerCoordinate,
  pointerDelta,
  positiveInteger,
  readRecord,
  requiredBoolean,
  requiredEnum,
  requiredField,
  requiredNodeId,
  requiredString,
} from "./receipt-boundary-validation.ts";

type PublicInputEvent = SytuiStepReceipt["input"]["events"][number];
type PublicInputKeyEvent = Extract<PublicInputEvent, { readonly type: "key" }>;
type PublicKeyboardOutcome = NonNullable<SytuiInteractionReceipt["keyboard"]>;
type PublicPointerOutcome = NonNullable<SytuiInteractionReceipt["pointer"]>;
type PublicInteractionSnapshot = SytuiApp<never>["interaction"]["snapshot"];

const MOUSE_FIELD_ADAPTERS: MouseFieldAdapters = {
  adaptInputModifiers,
  optionalField,
  pointerCoordinate,
  pointerDelta,
  requiredEnum,
  requiredField,
};

export function adaptInteractionReceipt(value: unknown): SytuiInteractionReceipt {
  const receipt = readRecord(value, "interaction receipt");
  return Object.freeze({
    command: nullableAdapt(requiredField(receipt, "command"), adaptCommandInvocation),
    event: adaptInputEvent(requiredField(receipt, "event")),
    handled: requiredBoolean(requiredField(receipt, "handled"), "handled state"),
    keyboard: nullableAdapt(requiredField(receipt, "keyboard"), adaptKeyboardOutcome),
    pointer: nullableAdapt(requiredField(receipt, "pointer"), adaptPointerOutcome),
    route: requiredEnum(
      requiredField(receipt, "route"),
      ["focus", "ignored", "keyboard", "paste", "pointer", "resize", "text"] as const,
      "interaction route",
    ),
    targetId: nullableNodeId(requiredField(receipt, "targetId"), "interaction target id"),
    terminalFocused: requiredBoolean(
      requiredField(receipt, "terminalFocused"),
      "terminal focus state",
    ),
    viewport: adaptViewport(requiredField(receipt, "viewport")),
  });
}

function adaptKeyboardOutcome(value: unknown): PublicKeyboardOutcome {
  const outcome = readRecord(value, "keyboard outcome");
  return Object.freeze({
    targetId: nullableNodeId(requiredField(outcome, "targetId"), "keyboard target id"),
    command: nullableAdapt(requiredField(outcome, "command"), adaptCommandInvocation),
    event: nullableAdapt(requiredField(outcome, "event"), adaptEventDispatchResult),
    handled: requiredBoolean(requiredField(outcome, "handled"), "keyboard handled state"),
    ...adaptKeyboardUnhandledReason(optionalField(outcome, "unhandledReason")),
  });
}

function adaptPointerOutcome(value: unknown): PublicPointerOutcome {
  const outcome = readRecord(value, "pointer outcome");
  return Object.freeze({
    targetId: nullableNodeId(requiredField(outcome, "targetId"), "pointer target id"),
    ownerId: nullableNodeId(requiredField(outcome, "ownerId"), "pointer owner id"),
    activated: requiredBoolean(requiredField(outcome, "activated"), "pointer activation"),
    cancelled: requiredBoolean(requiredField(outcome, "cancelled"), "pointer cancellation"),
    captured: requiredBoolean(requiredField(outcome, "captured"), "pointer capture"),
    event: nullableAdapt(requiredField(outcome, "event"), adaptEventDispatchResult),
  });
}

function adaptEventDispatchResult(value: unknown): NonNullable<PublicKeyboardOutcome["event"]> {
  const result = readRecord(value, "event dispatch result");
  const event = readRecord(requiredField(result, "event"), "event snapshot");
  return Object.freeze({
    event: Object.freeze({
      kind: requiredEnum(
        requiredField(event, "kind"),
        ["keyboard", "pointer", "programmatic", "wheel"] as const,
        "event kind",
      ),
      targetId: requiredNodeId(requiredField(event, "targetId"), "event target id"),
      currentTargetId: requiredNodeId(
        requiredField(event, "currentTargetId"),
        "event current target id",
      ),
      phase: requiredEnum(
        requiredField(event, "phase"),
        ["capture", "target", "bubble"] as const,
        "event phase",
      ),
      defaultPrevented: requiredBoolean(
        requiredField(event, "defaultPrevented"),
        "event default state",
      ),
      propagationStopped: requiredBoolean(
        requiredField(event, "propagationStopped"),
        "event propagation state",
      ),
      immediatePropagationStopped: requiredBoolean(
        requiredField(event, "immediatePropagationStopped"),
        "event immediate propagation state",
      ),
    }),
    path: adaptNodeIdArray(requiredField(result, "path"), "event path"),
  });
}

export function adaptInputEvent(value: unknown): PublicInputEvent {
  const event = readRecord(value, "input event");
  const routeGeneration = requiredReceiptString(
    requiredField(event, "routeGeneration"),
    "input route generation",
  );
  const type = requiredEnum(
    requiredField(event, "type"),
    [
      "key",
      "text",
      "paste",
      "mouse",
      "focus",
      "reply",
      "control",
      "resize",
      "signal",
      "eof",
      "error",
    ] as const,
    "input event type",
  );
  switch (type) {
    case "key":
      return adaptInputKeyEvent(event, routeGeneration);
    case "text":
      return adaptInputTextEvent(event, routeGeneration);
    case "paste":
      return Object.freeze({
        routeGeneration,
        type,
        text: requiredString(requiredField(event, "text"), "paste text"),
      });
    case "mouse":
      return adaptInputMouseEvent(event, routeGeneration, MOUSE_FIELD_ADAPTERS);
    case "focus":
      return Object.freeze({
        routeGeneration,
        type,
        focused: requiredBoolean(requiredField(event, "focused"), "focus state"),
      });
    case "reply":
      return Object.freeze({
        routeGeneration,
        type,
        kind: requiredEnum(
          requiredField(event, "kind"),
          ["osc", "dcs", "apc", "csi", "ss3"] as const,
          "reply kind",
        ),
        command: requiredString(requiredField(event, "command"), "reply command"),
        payload: requiredString(requiredField(event, "payload"), "reply payload"),
      });
    case "control":
      return Object.freeze({
        routeGeneration,
        type,
        kind: requiredEnum(
          requiredField(event, "kind"),
          ["csi", "ss3", "osc", "dcs", "apc", "c0"] as const,
          "control kind",
        ),
        command: requiredString(requiredField(event, "command"), "control command"),
        recognized: requiredBoolean(requiredField(event, "recognized"), "control recognition"),
      });
    case "resize":
      return Object.freeze({
        routeGeneration,
        type,
        columns: positiveInteger(requiredField(event, "columns"), "resize columns"),
        rows: positiveInteger(requiredField(event, "rows"), "resize rows"),
      });
    case "signal":
      return Object.freeze({
        routeGeneration,
        type,
        signal: requiredEnum(
          requiredField(event, "signal"),
          ["interrupt", "terminate", "quit", "hangup", "suspend", "window-change"] as const,
          "signal",
        ),
      });
    case "eof":
      return Object.freeze({ routeGeneration, type });
    case "error":
      return adaptInputErrorEvent(event, routeGeneration);
    default:
      return unreachable(type);
  }
}

function adaptInputTextEvent(
  event: Record<string, unknown>,
  routeGeneration: string,
): PublicInputEvent {
  const sourceKeyEvent = optionalField(event, "sourceKeyEvent");
  const text = requiredString(requiredField(event, "text"), "text event text");
  const composition = adaptInputTextCompositionFields(event, text);
  return Object.freeze({
    routeGeneration,
    type: "text" as const,
    text,
    ...composition,
    ...(sourceKeyEvent === undefined ? {} : { sourceKeyEvent: adaptInputKeyEvent(sourceKeyEvent) }),
  });
}

function adaptInputErrorEvent(
  event: Record<string, unknown>,
  routeGeneration: string,
): PublicInputEvent {
  return Object.freeze({
    routeGeneration,
    type: "error" as const,
    code: requiredEnum(
      requiredField(event, "code"),
      [
        "SYTUI_INPUT_INVALID_TIMESTAMP",
        "SYTUI_INPUT_MALFORMED_UTF8",
        "SYTUI_INPUT_MALFORMED_CONTROL",
        "SYTUI_INPUT_SEQUENCE_TIMEOUT",
        "SYTUI_INPUT_LIMIT_EXCEEDED",
        "SYTUI_INPUT_ROUTE_TAIL_QUARANTINED",
        "SYTUI_INPUT_TRUNCATED",
      ] as const,
      "input error code",
    ),
    class: requiredEnum(
      requiredField(event, "class"),
      ["invalid-input", "resource-limit", "stale-generation"] as const,
      "input error class",
    ),
    terminalOutcome: requiredEnum(
      requiredField(event, "terminalOutcome"),
      ["rejected", "unavailable"] as const,
      "input terminal outcome",
    ),
    retryability: requiredEnum(
      requiredField(event, "retryability"),
      ["after-correction", "never"] as const,
      "input retryability",
    ),
    expected: adaptErrorTextArray(requiredField(event, "expected"), "input expectations"),
    received: adaptErrorTextArray(requiredField(event, "received"), "input values"),
    remedy: canonicalErrorRemedy(requiredField(event, "remedy")),
  });
}

function adaptInputKeyEvent(value: unknown, routeGeneration?: string): PublicInputKeyEvent {
  const event = readRecord(value, "key event");
  const generation =
    routeGeneration ??
    requiredString(requiredField(event, "routeGeneration"), "key route generation");
  const eventType = optionalField(event, "eventType");
  const shiftedKey = optionalField(event, "shiftedKey");
  const baseLayoutKey = optionalField(event, "baseLayoutKey");
  const location = optionalField(event, "location");
  const text = optionalField(event, "text");
  return Object.freeze({
    routeGeneration: generation,
    type: requiredEnum(requiredField(event, "type"), ["key"] as const, "key event type"),
    key: requiredString(requiredField(event, "key"), "key value"),
    modifiers: adaptInputModifiers(requiredField(event, "modifiers"), "key modifiers"),
    ...(eventType === undefined
      ? {}
      : {
          eventType: requiredEnum(
            eventType,
            ["press", "repeat", "release"] as const,
            "key event type",
          ),
        }),
    ...(shiftedKey === undefined ? {} : { shiftedKey: requiredString(shiftedKey, "shifted key") }),
    ...(baseLayoutKey === undefined
      ? {}
      : { baseLayoutKey: requiredString(baseLayoutKey, "base layout key") }),
    ...(location === undefined
      ? {}
      : { location: requiredEnum(location, ["numpad"] as const, "key location") }),
    ...(text === undefined ? {} : { text: requiredString(text, "key text") }),
  });
}

export function adaptViewport(value: unknown): PublicInteractionSnapshot["viewport"] {
  if (value === null) return null;
  const viewport = readRecord(value, "viewport");
  return Object.freeze({
    columns: positiveInteger(requiredField(viewport, "columns"), "viewport columns"),
    rows: positiveInteger(requiredField(viewport, "rows"), "viewport rows"),
  });
}
