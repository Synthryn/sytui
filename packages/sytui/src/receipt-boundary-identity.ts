import type { SytuiInteractionReceipt } from "./index.ts";
import { adaptPointerIdentity } from "./receipt-pointer-contract.ts";
import { sanitizeSytuiReceiptText } from "./core/diagnostic-text.ts";
import {
  adaptBoundedArray,
  adaptCommandModifiers,
  MAX_PUBLIC_ARGUMENTS,
  MAX_PUBLIC_SEQUENCE_ITEMS,
  MAX_PUBLIC_STRING_LENGTH,
  nullableNodeId,
  optionalField,
  pointerCoordinate,
  pointerDelta,
  readRecord,
  requiredEnum,
  requiredField,
  requiredString,
} from "./receipt-boundary-validation.ts";
import { pointerAxis } from "./core/interaction-pointer-metadata.ts";

type PublicCommandInvocation = NonNullable<SytuiInteractionReceipt["command"]>;
type PublicCommandArgument = PublicCommandInvocation["arguments"][string];
type PublicKeyStroke = NonNullable<PublicCommandInvocation["sequence"]>[number];

export function adaptCommandInvocation(value: unknown): PublicCommandInvocation {
  const command = readRecord(value, "command invocation");
  const key = optionalReceiptString(command, "key", "command key");
  const modifiers = optionalField(command, "modifiers");
  const sequence = optionalField(command, "sequence");
  const gesture = optionalField(command, "gesture");
  const button = optionalField(command, "button");
  const pointer = optionalField(command, "pointer");
  return Object.freeze({
    commandId: requiredReceiptString(requiredField(command, "commandId"), "command id"),
    actionId: nullableReceiptString(requiredField(command, "actionId"), "action id"),
    inputRoute: requiredEnum(
      requiredField(command, "inputRoute"),
      ["keyboard", "pointer", "programmatic"] as const,
      "command input route",
    ),
    targetId: nullableNodeId(requiredField(command, "targetId"), "command target id"),
    arguments: adaptCommandArguments(requiredField(command, "arguments")),
    ...(key === undefined ? {} : { key }),
    ...(modifiers === undefined
      ? {}
      : { modifiers: adaptCommandModifiers(modifiers, "command modifiers") }),
    ...(sequence === undefined
      ? {}
      : {
          sequence: adaptBoundedArray(
            sequence,
            adaptKeyStroke,
            "command sequence",
            MAX_PUBLIC_SEQUENCE_ITEMS,
          ),
        }),
    ...(gesture === undefined
      ? {}
      : {
          gesture: requiredEnum(
            gesture,
            ["activate", "context", "drag", "scroll"] as const,
            "command gesture",
          ),
        }),
    ...(button === undefined
      ? {}
      : {
          button: requiredEnum(
            button,
            ["auxiliary", "primary", "secondary", null] as const,
            "command button",
          ),
        }),
    ...(pointer === undefined ? {} : { pointer: adaptPointerMetadata(pointer, "command pointer") }),
  });
}

function adaptPointerMetadata(
  value: unknown,
  label: string,
): NonNullable<PublicCommandInvocation["pointer"]> {
  const pointer = readRecord(value, label);
  const phase = requiredEnum(
    requiredField(pointer, "phase"),
    ["cancel", "move", "press", "release", "wheel"] as const,
    `${label} phase`,
  );
  const deltaColumn = pointerDelta(requiredField(pointer, "deltaColumn"), `${label} column delta`);
  const deltaRow = pointerDelta(requiredField(pointer, "deltaRow"), `${label} row delta`);
  const axis = pointerAxis(deltaColumn, deltaRow);
  const suppliedAxis = optionalField(pointer, "axis");
  if (suppliedAxis !== undefined && suppliedAxis !== axis) {
    throw new TypeError(`invalid ${label} axis`);
  }
  return Object.freeze({
    phase,
    column: pointerCoordinate(requiredField(pointer, "column"), `${label} column`),
    row: pointerCoordinate(requiredField(pointer, "row"), `${label} row`),
    deltaColumn,
    deltaRow,
    modifiers: adaptCommandModifiers(requiredField(pointer, "modifiers"), `${label} modifiers`),
    ...adaptPointerIdentity(pointer, label),
    ...(phase === "wheel" ? { axis } : {}),
  });
}

function adaptCommandArguments(value: unknown): Readonly<Record<string, PublicCommandArgument>> {
  const argumentsRecord = readRecord(value, "command arguments");
  const keys = Object.keys(argumentsRecord);
  if (keys.length > MAX_PUBLIC_ARGUMENTS) throw new TypeError("too many command arguments");
  const entries: [string, PublicCommandArgument][] = [];
  for (const key of keys) {
    if (key.length > MAX_PUBLIC_STRING_LENGTH)
      throw new TypeError("command argument key is too long");
    const safeKey = sanitizeSytuiReceiptText(key, MAX_PUBLIC_STRING_LENGTH);
    if (entries.some(([entryKey]) => entryKey === safeKey))
      throw new TypeError("duplicate command argument key");
    entries.push([safeKey, requiredCommandArgument(requiredField(argumentsRecord, key))]);
  }
  return Object.freeze(Object.fromEntries(entries));
}

function requiredCommandArgument(value: unknown): PublicCommandArgument {
  if (typeof value === "string") {
    return sanitizeSytuiReceiptText(value, MAX_PUBLIC_STRING_LENGTH);
  }
  if (typeof value === "boolean") return value;
  if (value === null) return null;
  if (typeof value === "number" && Number.isFinite(value)) return value;
  throw new TypeError("invalid command argument");
}

function adaptKeyStroke(value: unknown): PublicKeyStroke {
  const stroke = readRecord(value, "key stroke");
  const modifiers = optionalField(stroke, "modifiers");
  return Object.freeze({
    key: requiredReceiptString(requiredField(stroke, "key"), "stroke key"),
    ...(modifiers === undefined
      ? {}
      : { modifiers: adaptCommandModifiers(modifiers, "stroke modifiers") }),
  });
}

export function requiredReceiptString(value: unknown, label: string): string {
  return sanitizeSytuiReceiptText(requiredString(value, label), MAX_PUBLIC_STRING_LENGTH);
}

function nullableReceiptString(value: unknown, label: string): string | null {
  return value === null ? null : requiredReceiptString(value, label);
}

function optionalReceiptString(
  record: Record<string, unknown>,
  key: string,
  label: string,
): string | undefined {
  const value = optionalField(record, key);
  return value === undefined ? undefined : requiredReceiptString(value, label);
}
