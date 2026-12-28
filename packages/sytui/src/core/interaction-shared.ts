import { success, failure } from "../runtime/result.ts";
export type ActionId = bigint;
export type NodeId = bigint;

export const MAX_INTERACTION_COMMANDS = 65_536;
export const MAX_INTERACTION_BINDINGS = 65_536;
export const MAX_INTERACTION_TARGETS = 65_536;
export const MAX_INTERACTION_DEPTH = 256;
export const MAX_FOCUS_SCOPES = 256;
export const MAX_ESCAPE_ENTRIES = 256;
export const MAX_COMPOSITE_KEYS = 512;
export const MAX_COMPOSITE_KEY_LENGTH = 8;
export const MAX_COMPOSITE_TIMEOUT_MS = 60_000;
export const DEFAULT_COMPOSITE_TIMEOUT_MS = 1_000;

export type InteractionErrorCode =
  | "interaction-command-conflict"
  | "interaction-command-invalid"
  | "interaction-command-missing"
  | "interaction-event-failed"
  | "interaction-focus-invalid"
  | "interaction-hit-test-invalid"
  | "interaction-limit-exceeded"
  | "interaction-modal-invalid"
  | "interaction-pointer-invalid"
  | "interaction-target-invalid";

export interface InteractionError {
  readonly code: InteractionErrorCode;
  readonly operation: string;
  readonly expected: readonly string[];
  readonly received: readonly string[];
  readonly remedy: string;
  readonly severity: "error";
  readonly redacted: true;
}

export type InteractionResult<Value> =
  | Readonly<{ readonly ok: true; readonly value: Value }>
  | Readonly<{ readonly ok: false; readonly error: InteractionError }>;

export type KeyModifier = "alt" | "control" | "meta" | "shift" | "super";

export type KeyboardUnhandledReason = "no-focused-target" | "unknown-key" | "unmatched-route";

export interface KeyStroke {
  readonly key: string;
  readonly modifiers?: readonly KeyModifier[];
}

export interface KeyBinding {
  readonly keys?: readonly KeyStroke[];
  readonly sequence?: readonly KeyStroke[];
}

export type PointerGesture = "activate" | "context" | "drag" | "scroll";
export type PointerButton = "auxiliary" | "primary" | "secondary" | null;

type PointerDevice = "mouse" | "pen" | "touch" | "trackpad" | "unknown";

/** One primary contact is dispatched at a time; hosts that see more label them `multi-contact`. */
type PointerContactPolicy = "multi-contact" | "single-primary";

export interface PointerBinding {
  readonly gesture: PointerGesture;
  readonly button?: PointerButton;
}

export type PointerPhase = "cancel" | "move" | "press" | "release" | "wheel";

export interface PointerEventMetadata {
  readonly phase: PointerPhase;
  readonly column: number;
  readonly row: number;
  readonly deltaColumn: number;
  readonly deltaRow: number;
  readonly modifiers: readonly KeyModifier[];
  readonly pointerId?: number;
  /** Defaults to `mouse`. */
  readonly device?: PointerDevice;
  readonly isPrimary?: boolean;
  readonly contactCount?: number;
  readonly contactPolicy?: PointerContactPolicy;
}

export type CommandSource =
  | "host-safety"
  | "modal-scope"
  | "explicit-user"
  | "focused-component"
  | "ancestor"
  | "application"
  | "library";

export interface CommandContext {
  readonly focusedNodeId: NodeId | null;
  readonly modalScopeId: string | null;
  readonly focusScopeId?: string | null;
  readonly selectedNodeIds: readonly NodeId[];
  readonly inputRoute: "keyboard" | "pointer" | "programmatic";
  readonly values?: Readonly<Record<string, boolean | number | string>>;
}

export type CommandArgumentValue = boolean | number | string | null;

export interface CommandArgumentField {
  readonly name: string;
  readonly kind: "boolean" | "number" | "string";
  readonly required: boolean;
  readonly enumValues?: readonly string[];
}

export interface CommandArgumentSchema {
  readonly fields: readonly CommandArgumentField[];
}

export interface CommandDefinition {
  readonly id: string;
  readonly actionId?: ActionId;
  readonly title: string;
  readonly source: CommandSource;
  /** Optional inspectable layer name; defaults to the command source. */
  readonly layer?: string;
  readonly focusScopeId?: string | null;
  readonly targetId?: NodeId | null;
  readonly contextDomain?: string;
  readonly contextPredicate?: (context: CommandContext) => boolean;
  readonly argumentSchema?: CommandArgumentSchema;
  readonly keyboardRoutes?: readonly KeyBinding[];
  readonly pointerRoutes?: readonly PointerBinding[];
  readonly disabled?: boolean;
}

export interface CommandRegistration {
  readonly commandId: string;
  readonly bindingCount: number;
}

export interface CommandConflictDiagnostic {
  readonly input: "keyboard" | "pointer";
  readonly signature: string;
  readonly winner: string;
  readonly loser: string;
  readonly winnerSource: CommandSource;
  readonly loserSource: CommandSource;
  /** Present for keyboard routes whose signatures differ only by a prefix. */
  readonly kind?: "exact" | "prefix";
  readonly conflictingSignature?: string;
}

export interface CommandInvocation {
  readonly commandId: string;
  readonly actionId: string | null;
  readonly inputRoute: "keyboard" | "pointer" | "programmatic";
  readonly targetId: NodeId | null;
  readonly arguments: Readonly<Record<string, CommandArgumentValue>>;
  readonly key?: string;
  readonly modifiers?: readonly KeyModifier[];
  readonly sequence?: readonly KeyStroke[];
  readonly gesture?: PointerGesture;
  /** The pointer button that matched the command, or null for any button. */
  readonly button?: PointerButton;
  readonly pointer?: PointerEventMetadata;
}

export type CommandInput =
  | Readonly<{
      readonly kind: "keyboard";
      readonly sequence: readonly KeyStroke[];
      readonly targetId?: NodeId | null;
    }>
  | Readonly<{
      readonly kind: "pointer";
      readonly gesture: PointerGesture;
      readonly button?: PointerButton;
      readonly targetId?: NodeId | null;
      readonly pointer?: PointerEventMetadata;
    }>
  | Readonly<{
      readonly kind: "programmatic";
      readonly commandId: string;
      readonly targetId?: NodeId | null;
      readonly arguments?: Readonly<Record<string, CommandArgumentValue>>;
    }>;

export interface StoredCommand {
  readonly definition: CommandDefinition;
  readonly keyboard: readonly string[];
  readonly keyboardSequences?: readonly (readonly KeyStroke[])[];
  readonly pointer: readonly string[];
}

const SOURCE_RANK: Readonly<Record<CommandSource, number>> = Object.freeze({
  "host-safety": 700,
  "modal-scope": 600,
  "explicit-user": 500,
  "focused-component": 400,
  ancestor: 300,
  application: 200,
  library: 100,
});

const MODIFIER_ORDER: readonly KeyModifier[] = ["control", "alt", "shift", "meta", "super"];
export const KEY_ALIASES: Readonly<Record<string, string>> = Object.freeze({
  arrowdown: "down",
  arrowleft: "left",
  arrowright: "right",
  arrowup: "up",
  backspace: "backspace",
  capslock: "caps-lock",
  cr: "enter",
  del: "delete",
  esc: "escape",
  escape: "escape",
  linefeed: "enter",
  pagedn: "pagedown",
  pageup: "pageup",
  numlock: "num-lock",
  plus: "+",
  return: "enter",
  printscreen: "print-screen",
  scrolllock: "scroll-lock",
  space: "space",
  " ": "space",
  tab: "tab",
});

export function errorRecord(
  code: InteractionErrorCode,
  operation: string,
  expected: readonly string[],
  received: readonly string[],
  remedy: string,
): InteractionError {
  return Object.freeze({
    code,
    operation,
    expected: Object.freeze([...expected]),
    received: Object.freeze([...received]),
    remedy,
    severity: "error" as const,
    redacted: true as const,
  });
}

export function describeUnknown(value: unknown): string {
  if (value instanceof Error) return "handler threw an Error";
  if (typeof value === "string") return "handler threw a string";
  return "handler threw an unknown value";
}

export function validIdentifier(value: string): boolean {
  return /^[A-Za-z0-9@][A-Za-z0-9@._:+/-]{0,127}$/u.test(value);
}

export function commandsOverlap(left: CommandDefinition, right: CommandDefinition): boolean {
  const leftTarget = left.targetId;
  const rightTarget = right.targetId;
  const targetOverlap =
    leftTarget === undefined || rightTarget === undefined || leftTarget === rightTarget;
  if (!targetOverlap) return false;
  return (
    left.contextDomain === undefined ||
    right.contextDomain === undefined ||
    left.contextDomain === right.contextDomain
  );
}

export function decimalId(value: bigint): string {
  return value.toString(10);
}

export function normalizeModifiers(
  modifiers: readonly KeyModifier[] | undefined,
): readonly KeyModifier[] {
  const source = new Set<KeyModifier>(modifiers ?? []);
  return Object.freeze(MODIFIER_ORDER.filter((modifier) => source.has(modifier)));
}

export function isKnownKeyName(key: string): boolean {
  const normalized = key.toLowerCase();
  if (Object.hasOwn(KEY_ALIASES, normalized)) return true;
  if (KNOWN_KEY_NAMES.has(normalized)) return true;
  if (/^f(?:[1-9]|[12][0-9]|3[0-5])$/u.test(normalized)) return true;
  return isPrintableKeyName(key);
}

const KNOWN_KEY_NAMES: ReadonlySet<string> = new Set<string>([
  "backspace",
  "begin",
  "capslock",
  "contextmenu",
  "caps-lock",
  "delete",
  "down",
  "end",
  "enter",
  "escape",
  "home",
  "insert",
  "left",
  "menu",
  "numlock",
  "num-lock",
  "pagedown",
  "pageup",
  "pause",
  "printscreen",
  "print-screen",
  "right",
  "scroll-lock",
  "scrolllock",
  "space",
  "tab",
  "up",
  "kp-begin",
  "kp-0",
  "kp-1",
  "kp-2",
  "kp-3",
  "kp-4",
  "kp-5",
  "kp-6",
  "kp-7",
  "kp-8",
  "kp-9",
  "kp-decimal",
  "kp-divide",
  "kp-multiply",
  "kp-subtract",
  "kp-add",
  "kp-enter",
  "kp-equal",
  "kp-separator",
  "kp-left",
  "kp-right",
  "kp-up",
  "kp-down",
  "kp-pageup",
  "kp-pagedown",
  "kp-home",
  "kp-end",
  "kp-insert",
  "kp-delete",
  "media-fast-forward",
  "media-next",
  "media-pause",
  "media-play",
  "media-play-pause",
  "media-previous",
  "media-record",
  "media-reverse",
  "media-rewind",
  "media-stop",
  "mute",
  "volume-down",
  "volume-up",
]);

function isPrintableKeyName(value: string): boolean {
  if (value.length === 0) return false;
  let codePoints = 0;
  for (const character of value) {
    const codePoint = character.codePointAt(0) ?? 0;
    if (codePoint < 0x20 || (codePoint >= 0x7f && codePoint <= 0x9f)) return false;
    codePoints += 1;
  }
  return codePoints === 1;
}

export function bindingKeys(binding: KeyBinding): readonly KeyStroke[] {
  return binding.sequence ?? binding.keys ?? [];
}

export function pointerSignature(binding: PointerBinding): string {
  return `${binding.gesture}:${binding.button ?? "all"}`;
}

export function sourceRank(source: CommandSource): number {
  return SOURCE_RANK[source];
}

export function isCommandSource(value: unknown): value is CommandSource {
  return typeof value === "string" && Object.hasOwn(SOURCE_RANK, value);
}

export function actionIdValue(actionId: ActionId | undefined): string | null {
  return actionId === undefined ? null : decimalId(actionId);
}

export function validateArguments(
  schema: CommandArgumentSchema | undefined,
  values: Readonly<Record<string, CommandArgumentValue>> | undefined,
): InteractionResult<Readonly<Record<string, CommandArgumentValue>>> {
  const input = values ?? {};
  if (schema === undefined) return success(Object.freeze({ ...input }));
  const fields = new Map<string, CommandArgumentField>(
    schema.fields.map((field) => [field.name, field]),
  );
  if (fields.size !== schema.fields.length || schema.fields.length > 128) {
    return failure(
      errorRecord(
        "interaction-command-invalid",
        "interaction.command.arguments",
        ["unique argument fields within the 128-field limit"],
        [String(schema.fields.length)],
        "define each command argument once",
      ),
    );
  }
  for (const [name, value] of Object.entries(input)) {
    const field = fields.get(name);
    if (field === undefined) {
      return failure(
        errorRecord(
          "interaction-command-invalid",
          "interaction.command.arguments",
          ["only declared argument names"],
          [name],
          "remove the undeclared argument",
        ),
      );
    }
    const valid =
      (field.kind === "string" && typeof value === "string") ||
      (field.kind === "number" && typeof value === "number" && Number.isFinite(value)) ||
      (field.kind === "boolean" && typeof value === "boolean");
    if (!valid || (field.enumValues !== undefined && !field.enumValues.includes(String(value)))) {
      return failure(
        errorRecord(
          "interaction-command-invalid",
          "interaction.command.arguments",
          [`${field.name} must be a ${field.kind} accepted by its schema`],
          [String(value)],
          "send arguments matching the registered command schema",
        ),
      );
    }
  }
  for (const field of schema.fields) {
    if (field.required && !(field.name in input)) {
      return failure(
        errorRecord(
          "interaction-command-invalid",
          "interaction.command.arguments",
          [`required argument ${field.name}`],
          ["missing"],
          "provide every required command argument",
        ),
      );
    }
  }
  return success(Object.freeze({ ...input }));
}
