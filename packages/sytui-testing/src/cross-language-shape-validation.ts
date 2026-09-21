import { NATIVE_WIRE_LIMITS, type JsonValue } from "@sytui/spec";

import {
  exactRecord,
  hasExactKeys,
  isJsonArray,
  isRecord,
  isRevision,
  isUint64,
  utf8Bytes,
} from "./cross-language-bounded-json.ts";
import type { CrossLanguageField } from "./cross-language.ts";

export function validateStimulusSceneShape(value: JsonValue): string | null {
  if (
    !isRecord(value) ||
    !exactRecord(value, ["children", "className", "key", "kind"]) ||
    value.kind !== "view" ||
    typeof value.key !== "string" ||
    typeof value.className !== "string" ||
    utf8Bytes(value.key) > 128 ||
    utf8Bytes(value.className) > 256 ||
    !isJsonArray(value.children) ||
    value.children.length !== 1
  ) {
    return "stimulus scene is malformed";
  }
  const child = value.children[0];
  if (
    !isRecord(child) ||
    !exactRecord(child, ["className", "key", "kind", "semanticRole"]) ||
    child.kind !== "text" ||
    child.semanticRole !== "button" ||
    typeof child.key !== "string" ||
    typeof child.className !== "string" ||
    utf8Bytes(child.key) > 128 ||
    utf8Bytes(child.className) > 256
  ) {
    return "stimulus text node is malformed";
  }
  return utf8Bytes(value.className) <= 256 && utf8Bytes(child.className) <= 256
    ? null
    : "stimulus style exceeds its byte bound";
}

export function validateArtifactShape(value: JsonValue, field: CrossLanguageField): string | null {
  switch (field) {
    case "scene":
      return validateSceneShape(value);
    case "mutation":
      return exactRecord(value, ["accepted", "transaction"]) &&
        typeof value.accepted === "boolean" &&
        isUint64(value.transaction)
        ? null
        : "scene mutation artifact is malformed";
    case "style":
      return validateStyleShape(value);
    case "focus":
      return validateFocusShape(value);
    case "input":
      return validateInputShape(value);
    case "error":
      return validateErrorShape(value);
    case "cancel":
      return exactRecord(value, ["lateEvents", "state"]) &&
        typeof value.lateEvents === "string" &&
        typeof value.state === "string" &&
        utf8Bytes(value.lateEvents) <= 64 &&
        utf8Bytes(value.state) <= 64
        ? null
        : "cancellation artifact is malformed";
    case "close":
      return exactRecord(value, ["idempotent", "state"]) &&
        typeof value.idempotent === "boolean" &&
        typeof value.state === "string" &&
        utf8Bytes(value.state) <= 64
        ? null
        : "close artifact is malformed";
    case "semanticSnapshot":
      return null;
    case "events":
      return validateEventsShape(value);
    case "cellFrame":
      return null;
    case "version":
      return validateVersionShape(value);
    case "limits":
      return validateLimitShape(value);
  }
}

function validateSceneShape(value: JsonValue): string | null {
  if (!isRecord(value) || !exactRecord(value, ["nodes", "rootId"]) || !isUint64(value.rootId)) {
    return "scene artifact is malformed";
  }
  if (!Array.isArray(value.nodes) || value.nodes.length === 0 || value.nodes.length > 256) {
    return "scene node list is outside its bound";
  }
  for (const node of value.nodes) {
    if (
      !isRecord(node) ||
      (node.kind !== "view" && node.kind !== "text") ||
      !exactRecord(
        node,
        node.kind === "text" ? ["children", "id", "kind", "text"] : ["children", "id", "kind"],
      ) ||
      !isUint64(node.id) ||
      !Array.isArray(node.children) ||
      node.children.length > 256 ||
      !node.children.every(isUint64)
    ) {
      return "scene node is malformed";
    }
    if (node.kind === "text" && (typeof node.text !== "string" || utf8Bytes(node.text) > 65_536)) {
      return "scene text exceeds its byte bound";
    }
  }
  return null;
}

function validateStyleShape(value: JsonValue): string | null {
  if (!isRecord(value) || !exactRecord(value, ["classes"]) || !Array.isArray(value.classes)) {
    return "style artifact is malformed";
  }
  return value.classes.length <= 32 &&
    value.classes.every(
      (entry) => typeof entry === "string" && entry.length > 0 && utf8Bytes(entry) <= 256,
    )
    ? null
    : "style class list exceeds its bound";
}

function validateFocusShape(value: JsonValue): string | null {
  if (
    !isRecord(value) ||
    !exactRecord(value, ["focusedNodeId", "order", "scope"]) ||
    (value.focusedNodeId !== null && !isUint64(value.focusedNodeId)) ||
    typeof value.scope !== "string" ||
    utf8Bytes(value.scope) > 128 ||
    !Array.isArray(value.order)
  ) {
    return "focus artifact is malformed";
  }
  return value.order.length <= 256 && value.order.every(isUint64)
    ? null
    : "focus order exceeds its bound";
}

export function validateInputShape(value: JsonValue): string | null {
  if (
    !isRecord(value) ||
    !exactRecord(value, ["commandId", "key", "modifiers", "outcome", "route"]) ||
    typeof value.commandId !== "string" ||
    typeof value.key !== "string" ||
    (value.route !== "keyboard" && value.route !== "pointer") ||
    (value.outcome !== "completed" &&
      value.outcome !== "cancelled" &&
      value.outcome !== "failed" &&
      value.outcome !== "rejected") ||
    !Array.isArray(value.modifiers) ||
    value.modifiers.length > 4 ||
    !value.modifiers.every(
      (entry) => entry === "alt" || entry === "control" || entry === "meta" || entry === "shift",
    )
  ) {
    return "input artifact is malformed";
  }
  return utf8Bytes(value.commandId) <= 128 && utf8Bytes(value.key) <= 64
    ? null
    : "input text exceeds its bound";
}

function validateErrorShape(value: JsonValue): string | null {
  if (!isRecord(value) || !exactRecord(value, ["invalidVersion", "limit"])) {
    return "error artifact is malformed";
  }
  for (const key of ["invalidVersion", "limit"] as const) {
    const entry = value[key];
    if (
      !isRecord(entry) ||
      !exactRecord(entry, ["rejected"]) ||
      typeof entry.rejected !== "boolean"
    ) {
      return "error outcome is malformed";
    }
  }
  return null;
}

function validateEventsShape(value: JsonValue): string | null {
  if (!Array.isArray(value) || value.length > 256) return "event list exceeds its bound";
  for (const event of value) {
    if (!isRecord(event) || typeof event.kind !== "string") return "event artifact is malformed";
    const keys =
      event.kind === "keyboard"
        ? ["key", "kind", "modifiers", "sequence", "targetId"]
        : event.kind === "action"
          ? ["actionId", "commandId", "inputRoute", "kind", "outcome", "sequence", "targetId"]
          : [];
    if (
      keys.length === 0 ||
      !exactRecord(event, keys) ||
      !isUint64(event.sequence) ||
      !isUint64(event.targetId)
    ) {
      return "event artifact is malformed";
    }
    if (event.kind === "keyboard") {
      if (
        typeof event.key !== "string" ||
        utf8Bytes(event.key) > 64 ||
        !Array.isArray(event.modifiers) ||
        event.modifiers.length > 4 ||
        !event.modifiers.every(
          (entry) =>
            entry === "alt" || entry === "control" || entry === "meta" || entry === "shift",
        )
      ) {
        return "keyboard event is malformed";
      }
    } else if (
      !isUint64(event.actionId) ||
      typeof event.commandId !== "string" ||
      utf8Bytes(event.commandId) > 128 ||
      (event.inputRoute !== "keyboard" &&
        event.inputRoute !== "pointer" &&
        event.inputRoute !== "programmatic") ||
      (event.outcome !== "completed" &&
        event.outcome !== "cancelled" &&
        event.outcome !== "failed" &&
        event.outcome !== "rejected")
    ) {
      return "action event is malformed";
    }
  }
  return null;
}

function validateVersionShape(value: JsonValue): string | null {
  if (
    !isRecord(value) ||
    !exactRecord(value, ["nativeWire", "protocol", "specRevision"]) ||
    typeof value.nativeWire !== "string" ||
    typeof value.specRevision !== "string" ||
    !isRevision(value.protocol)
  ) {
    return "wire version artifact is malformed";
  }
  return null;
}

function validateLimitShape(value: JsonValue): string | null {
  if (!isRecord(value) || !hasExactKeys(value, Object.keys(NATIVE_WIRE_LIMITS))) {
    return "wire limits artifact is malformed";
  }
  return Object.values(value).every(
    (entry) => typeof entry === "number" && Number.isSafeInteger(entry) && entry >= 0,
  )
    ? null
    : "wire limit value is malformed";
}
