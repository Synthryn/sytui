import { sanitizeSytuiReceiptText } from "./core/diagnostic-text.ts";
import type {
  SytuiKeySequenceConflict,
  SytuiKeySequenceContract,
  SytuiKeySequenceProgress,
} from "./key-sequence-types.ts";

const MAX_ITEMS = 512;
const MAX_TEXT = 1_048_576;
const MODIFIERS = ["alt", "control", "meta", "shift"] as const;

function adaptKeySequenceProgress(value: unknown): SytuiKeySequenceProgress {
  const record = readRecord(value, "key sequence progress");
  let contracts: readonly SytuiKeySequenceContract[] | undefined;
  let conflicts: readonly SytuiKeySequenceConflict[] | undefined;
  // The host builds both lists on first read, so they are adapted on first read too.
  return Object.freeze({
    pending: adaptArray(field(record, "pending"), adaptStroke, "pending key sequence"),
    pendingDisplay: nullableText(field(record, "pendingDisplay"), "pending key display"),
    pendingSinceMs: nullableTimestamp(field(record, "pendingSince"), "pending key start time"),
    pendingDeadlineMs: nullableTimestamp(field(record, "pendingDeadline"), "pending key deadline"),
    timeoutMs: nonNegativeInteger(field(record, "timeoutMs"), "key timeout"),
    allowOverlapping: boolean(field(record, "allowOverlapping"), "key overlap policy"),
    get contracts(): readonly SytuiKeySequenceContract[] {
      return (contracts ??= adaptArray(field(record, "contracts"), adaptContract, "key contracts"));
    },
    get conflicts(): readonly SytuiKeySequenceConflict[] {
      return (conflicts ??= adaptArray(
        conflictList(record).slice(0, MAX_ITEMS),
        adaptConflict,
        "key conflicts",
      ));
    },
    get conflictCount(): number {
      return conflictList(record).length;
    },
  });
}

function conflictList(record: Record<string, unknown>): readonly unknown[] {
  const conflicts: unknown = field(record, "conflicts");
  if (!Array.isArray(conflicts)) throw new TypeError("invalid key conflicts");
  return conflicts;
}

export function adaptOptionalKeySequenceProgress(value: unknown): SytuiKeySequenceProgress | null {
  return value === undefined || value === null ? null : adaptKeySequenceProgress(value);
}

function adaptContract(value: unknown): SytuiKeySequenceContract {
  const record = readRecord(value, "key sequence contract");
  return Object.freeze({
    id: text(field(record, "id"), "key contract id"),
    commandId: text(field(record, "commandId"), "key command id"),
    signature: text(field(record, "signature"), "key signature"),
    display: text(field(record, "display"), "key display"),
    sequence: adaptArray(field(record, "sequence"), adaptStroke, "contract key sequence"),
  });
}

function adaptConflict(value: unknown): SytuiKeySequenceConflict {
  const record = readRecord(value, "key sequence conflict");
  const kind = field(record, "kind");
  if (kind !== "exact" && kind !== "prefix") throw new TypeError("invalid key conflict kind");
  return Object.freeze({
    kind,
    signature: text(field(record, "signature"), "key conflict signature"),
    conflictingSignature: text(field(record, "conflictingSignature"), "conflicting key signature"),
    contractId: text(field(record, "contractId"), "key contract id"),
    conflictingContractId: text(
      field(record, "conflictingContractId"),
      "conflicting key contract id",
    ),
    commandId: text(field(record, "commandId"), "key command id"),
    conflictingCommandId: text(field(record, "conflictingCommandId"), "conflicting key command id"),
  });
}

function adaptStroke(value: unknown): {
  readonly key: string;
  readonly modifiers: readonly ("alt" | "control" | "meta" | "shift")[];
} {
  const record = readRecord(value, "key stroke");
  const modifiers = field(record, "modifiers");
  if (!Array.isArray(modifiers) || modifiers.length > 4)
    throw new TypeError("invalid key modifiers");
  const normalized = modifiers.map((modifier) => {
    if (!isModifier(modifier)) throw new TypeError("invalid key modifier");
    return modifier;
  });
  if (new Set(normalized).size !== normalized.length) throw new TypeError("duplicate key modifier");
  return Object.freeze({
    key: text(field(record, "key"), "stroke key"),
    modifiers: Object.freeze(normalized),
  });
}

function adaptArray<Value>(
  value: unknown,
  adapt: (value: unknown) => Value,
  label: string,
): readonly Value[] {
  if (!Array.isArray(value) || value.length > MAX_ITEMS) throw new TypeError(`invalid ${label}`);
  return Object.freeze(value.map(adapt));
}

function readRecord(value: unknown, label: string): Record<string, unknown> {
  if (!isRecord(value) || Array.isArray(value)) {
    throw new TypeError(`invalid ${label}`);
  }
  return value;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function isModifier(value: unknown): value is (typeof MODIFIERS)[number] {
  return MODIFIERS.some((modifier) => modifier === value);
}

function field(record: Record<string, unknown>, name: string): unknown {
  if (!Object.hasOwn(record, name)) throw new TypeError(`missing key progress field ${name}`);
  return record[name];
}

function text(value: unknown, label: string): string {
  if (typeof value !== "string" || value.length > MAX_TEXT) throw new TypeError(`invalid ${label}`);
  return sanitizeSytuiReceiptText(value, MAX_TEXT);
}

function nullableText(value: unknown, label: string): string | null {
  return value === null ? null : text(value, label);
}

function nullableTimestamp(value: unknown, label: string): number | null {
  if (value === null) return null;
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
    throw new TypeError(`invalid ${label}`);
  }
  return value;
}

function nonNegativeInteger(value: unknown, label: string): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) {
    throw new TypeError(`invalid ${label}`);
  }
  return value;
}

function boolean(value: unknown, label: string): boolean {
  if (typeof value !== "boolean") throw new TypeError(`invalid ${label}`);
  return value;
}
