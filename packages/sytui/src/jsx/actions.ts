import { sanitizeSytuiReceiptText } from "../core/diagnostic-text.ts";
import {
  MAX_COMPOSITE_KEY_LENGTH,
  type KeyModifier,
  type KeyStroke,
  type PointerEventMetadata,
} from "../core/interaction-shared.ts";
import { isSafeHyperlinkUri } from "../core/link-policy.ts";
import { normalizeKeyStroke } from "../core/interaction-commands-normalization.ts";
import type { ActionBinding, SceneSnapshot } from "../spec/index.ts";

const MAX_HANDLERS = 4_096;
/** Keep layered action ownership bounded per registry. */
export const MAX_ACTION_LEASES = 4_096;
const COMMAND_PATTERN = /^[A-Za-z0-9@][A-Za-z0-9@._:+/-]{0,127}$/u;
/** Keep link labels bounded before they enter an app-owned opener. */
export const MAX_ACTION_LINK_DISPLAY_LENGTH = 4_096;
const MAX_ERROR_NAME_LENGTH = 128;

export interface UIActionContext {
  readonly nodeId: string;
  readonly actionId: string;
  readonly commandId: string;
  readonly inputRoute: "keyboard" | "pointer" | "programmatic";
  readonly key?: string;
  readonly modifiers?: readonly ("alt" | "control" | "meta" | "shift")[];
  readonly sequence?: readonly KeyStroke[];
  readonly gesture?: "activate" | "context" | "drag" | "scroll";
  readonly button?: "auxiliary" | "primary" | "secondary" | null;
  /** Validated link facts from the committed semantic node; opening stays app-owned. */
  readonly link?: UIActionLinkMetadata;
  /** Pointer geometry preserved for controller adapters and custom actions. */
  readonly pointer?: UIPointerActionMetadata;
}

/** Immutable, terminal-safe link facts carried to an application action handler. */
export interface UIActionLinkMetadata {
  readonly uri: string;
  readonly display: string;
}

/** Bounded pointer facts attached to a semantic action invocation. */
export interface UIPointerActionMetadata {
  readonly phase: "cancel" | "move" | "press" | "release" | "wheel";
  readonly x: number;
  readonly y: number;
  readonly dx: number;
  readonly dy: number;
  readonly deltaColumn?: number;
  readonly deltaRow?: number;
  readonly axis?: "both" | "horizontal" | "none" | "vertical";
  readonly modifiers: readonly ("alt" | "control" | "meta" | "shift")[];
  /** Stable host-assigned identity for the active contact. */
  readonly pointerId?: number;
  /** Physical source of the pointer sample. */
  readonly device?: "mouse" | "pen" | "touch" | "trackpad" | "unknown";
  /** Whether this sample belongs to the primary contact. */
  readonly isPrimary?: boolean;
  /** Number of simultaneously observed contacts, when known. */
  readonly contactCount?: number;
  /** Explicit policy for simultaneous contacts. */
  readonly contactPolicy?: "multi-contact" | "single-primary";
  readonly wheel?: Readonly<{
    readonly axis: "both" | "horizontal" | "none" | "vertical";
    readonly direction: "down" | "left" | "right" | "up";
    readonly delta: number;
    readonly deltaColumn: number;
    readonly deltaRow: number;
  }>;
}

/** Convert one normalized host pointer sample to immutable action metadata. */
export function actionPointerForInvocation(
  pointer: PointerEventMetadata | undefined,
): UIPointerActionMetadata | undefined {
  if (pointer === undefined) return undefined;
  const wheel = pointer.phase === "wheel" ? wheelMetadata(pointer) : undefined;
  const action = {
    dx: pointer.deltaColumn,
    dy: pointer.deltaRow,
    modifiers: Object.freeze([...pointer.modifiers]),
    phase: pointer.phase,
    x: pointer.column,
    y: pointer.row,
    ...(pointer.pointerId === undefined ? {} : { pointerId: pointer.pointerId }),
    ...(pointer.device === undefined ? {} : { device: pointer.device }),
    ...(pointer.isPrimary === undefined ? {} : { isPrimary: pointer.isPrimary }),
    ...(pointer.contactCount === undefined ? {} : { contactCount: pointer.contactCount }),
    ...(pointer.contactPolicy === undefined ? {} : { contactPolicy: pointer.contactPolicy }),
    ...(pointer.phase === "wheel"
      ? {
          axis: pointerAxis(pointer.deltaColumn, pointer.deltaRow),
          deltaColumn: pointer.deltaColumn,
          deltaRow: pointer.deltaRow,
        }
      : {}),
    ...(wheel === undefined ? {} : { wheel }),
  };
  return Object.freeze(action);
}

function pointerAxis(
  deltaColumn: number,
  deltaRow: number,
): "both" | "horizontal" | "none" | "vertical" {
  const horizontal = deltaColumn !== 0;
  const vertical = deltaRow !== 0;
  if (horizontal && vertical) return "both";
  if (horizontal) return "horizontal";
  if (vertical) return "vertical";
  return "none";
}

function wheelMetadata(
  pointer: PointerEventMetadata,
): NonNullable<UIPointerActionMetadata["wheel"]> | undefined {
  const deltaColumn = pointer.deltaColumn;
  const deltaRow = pointer.deltaRow;
  const delta = deltaColumn !== 0 ? deltaColumn : deltaRow;
  if (delta === 0) return undefined;
  const direction =
    deltaColumn !== 0 ? (deltaColumn < 0 ? "left" : "right") : deltaRow < 0 ? "up" : "down";
  return Object.freeze({
    axis: pointerAxis(deltaColumn, deltaRow),
    delta,
    deltaColumn,
    deltaRow,
    direction,
  });
}

export type UIActionHandler = (context: UIActionContext) => void | Promise<void>;

export type UIActionErrorCode =
  | "action-handler-failed"
  | "action-handler-missing"
  | "action-invalid-input"
  | "action-limit-exceeded"
  | "action-not-found"
  | "action-disabled";

export interface UIActionError {
  readonly code: UIActionErrorCode;
  readonly operation: string;
  readonly expected: readonly string[];
  readonly received: readonly string[];
  readonly remedy: string;
  readonly redacted: true;
}

export type UIActionResult<Value> =
  | Readonly<{ readonly ok: true; readonly value: Value }>
  | Readonly<{ readonly ok: false; readonly error: UIActionError }>;

export interface UIActionDispatch {
  readonly nodeId: string;
  readonly actionId: string;
  readonly commandId: string;
  readonly inputRoute: "keyboard" | "pointer" | "programmatic";
  readonly link?: UIActionLinkMetadata;
}

export interface UIActionRegistryOptions {
  readonly maxHandlers?: number;
  readonly maxLeases?: number;
}

/** Opaque ownership token for one temporary command-handler registration. */
export interface UIActionRegistrationLease {
  readonly commandId: string;
  release(): boolean;
}

interface ActionHandlerSource {
  readonly handler: UIActionHandler | undefined;
  readonly order: bigint;
}

interface ActionLeaseEntry extends ActionHandlerSource {
  readonly commandId: string;
  released: boolean;
}

interface ActionCommandState {
  external: ActionHandlerSource;
  readonly leases: Set<ActionLeaseEntry>;
}

/** Keeps executable callbacks outside immutable scene props while sharing routes. */
export class UIActionRegistry {
  readonly #handlers = new Map<string, UIActionHandler>();
  readonly #commandStates = new Map<string, ActionCommandState>();
  readonly #maxHandlers: number;
  readonly #maxLeases: number;
  #activeLeases = 0;
  #nextOrder = 0n;

  constructor(options: UIActionRegistryOptions = {}) {
    const maxHandlers = options.maxHandlers ?? MAX_HANDLERS;
    if (!Number.isSafeInteger(maxHandlers) || maxHandlers < 1 || maxHandlers > MAX_HANDLERS) {
      throw new ActionInputError("handler limit must be a positive bounded integer");
    }
    const maxLeases = options.maxLeases ?? MAX_ACTION_LEASES;
    if (!Number.isSafeInteger(maxLeases) || maxLeases < 1 || maxLeases > MAX_ACTION_LEASES) {
      throw new ActionInputError("lease limit must be a positive bounded integer");
    }
    this.#maxHandlers = maxHandlers;
    this.#maxLeases = maxLeases;
  }

  /** Resolve once at host dispatch admission; ownership stays with the registration lease. */
  getHandler(commandId: string): UIActionHandler | undefined {
    return this.#handlers.get(commandId);
  }

  register(commandId: string, handler: UIActionHandler): UIActionResult<null> {
    if (!isValidActionRegistration(commandId, handler)) {
      return invalidActionRegistration(commandId, handler);
    }
    if (!this.#handlers.has(commandId) && this.#handlers.size >= this.#maxHandlers) {
      return failure(
        error(
          "action-limit-exceeded",
          "action.register",
          [`at most ${this.#maxHandlers} handlers`],
          [String(this.#handlers.size + 1)],
          "remove an unused handler before registering another command",
        ),
      );
    }
    const state = this.#commandStates.get(commandId);
    if (state !== undefined) {
      state.external = { handler, order: this.nextOrder() };
    }
    this.#handlers.set(commandId, handler);
    return success(null);
  }

  /** Register a temporary handler whose exact token can release only itself. */
  registerLease(
    commandId: string,
    handler: UIActionHandler,
  ): UIActionResult<UIActionRegistrationLease> {
    if (!isValidActionRegistration(commandId, handler)) {
      return invalidActionRegistration(commandId, handler);
    }
    if (!this.#handlers.has(commandId) && this.#handlers.size >= this.#maxHandlers) {
      return failure(
        error(
          "action-limit-exceeded",
          "action.register",
          [`at most ${this.#maxHandlers} handlers`],
          [String(this.#handlers.size + 1)],
          "remove an unused handler before registering another command",
        ),
      );
    }
    if (this.#activeLeases >= this.#maxLeases) {
      return failure(
        error(
          "action-limit-exceeded",
          "action.register",
          [`at most ${this.#maxLeases} action leases`],
          [String(this.#activeLeases + 1)],
          "release an existing action lease before registering another one",
        ),
      );
    }

    let state = this.#commandStates.get(commandId);
    if (state === undefined) {
      const current = this.#handlers.get(commandId);
      state = {
        external:
          current === undefined
            ? { handler: undefined, order: -1n }
            : { handler: current, order: this.nextOrder() },
        leases: new Set(),
      };
      this.#commandStates.set(commandId, state);
    }
    const entry: ActionLeaseEntry = {
      commandId,
      handler,
      order: this.nextOrder(),
      released: false,
    };
    state.leases.add(entry);
    this.#activeLeases += 1;
    this.#handlers.set(commandId, handler);
    return success(
      Object.freeze({
        commandId,
        release: (): boolean => this.releaseLease(entry),
      }),
    );
  }

  unregister(commandId: string): UIActionResult<null> {
    const state = this.#commandStates.get(commandId);
    if (state === undefined) {
      this.#handlers.delete(commandId);
      return success(null);
    }
    state.external = { handler: undefined, order: this.nextOrder() };
    this.applyEffectiveHandler(commandId, state);
    return success(null);
  }

  private releaseLease(entry: ActionLeaseEntry): boolean {
    if (entry.released) return false;
    entry.released = true;
    this.#activeLeases -= 1;
    const state = this.#commandStates.get(entry.commandId);
    if (state === undefined) return true;
    state.leases.delete(entry);
    this.applyEffectiveHandler(entry.commandId, state);
    if (state.leases.size === 0) this.#commandStates.delete(entry.commandId);
    return true;
  }

  private nextOrder(): bigint {
    const order = this.#nextOrder;
    this.#nextOrder += 1n;
    return order;
  }

  private applyEffectiveHandler(commandId: string, state: ActionCommandState): void {
    let source = state.external;
    for (const lease of state.leases) {
      if (!lease.released && lease.order > source.order) source = lease;
    }
    if (source.handler === undefined) this.#handlers.delete(commandId);
    else this.#handlers.set(commandId, source.handler);
  }

  async dispatch(
    scene: SceneSnapshot,
    nodeId: string,
    input: UIActionInput,
  ): Promise<UIActionResult<UIActionDispatch>> {
    const node = scene.nodes.find((candidate) => candidate.id === nodeId);
    if (node === undefined) {
      return failure(
        error(
          "action-not-found",
          "action.dispatch",
          ["a node ID present in the committed scene"],
          [nodeId],
          "dispatch against the current scene revision",
        ),
      );
    }
    if (node.style.interaction.disabled || node.semantics?.state.disabled === true) {
      return disabledFailure(
        ["node"],
        "enable the node in its committed style and semantic state before dispatching input",
      );
    }
    const match = matchingBinding(node.bindings, input);
    if (match === null) {
      const disabledMatch = matchingBinding(node.bindings, input, true);
      if (disabledMatch?.binding.disabled === true) {
        return disabledFailure(
          [disabledMatch.binding.commandId],
          "enable the matched action binding before dispatching input",
        );
      }
      return failure(
        error(
          "action-not-found",
          "action.dispatch",
          ["a binding matching the input route"],
          [input.kind],
          "declare equivalent keyboard and pointer routes on the action binding",
        ),
      );
    }
    if (match.binding.disabled) {
      return disabledFailure(
        [match.binding.commandId],
        "enable the matched action binding before dispatching input",
      );
    }
    const link = actionLinkForNode(node);
    if (node.semantics?.role === "link" && link === undefined) {
      return failure(
        error(
          "action-invalid-input",
          "action.dispatch",
          ["a committed link with a safe URI and display label"],
          [nodeId],
          "render a new scene with a valid link target before dispatching the action",
        ),
      );
    }
    const handler = this.#handlers.get(match.binding.commandId);
    if (handler === undefined) {
      return failure(
        error(
          "action-handler-missing",
          "action.dispatch",
          ["a registered handler for the bound command ID"],
          [match.binding.commandId],
          "register the command handler before dispatching input",
        ),
      );
    }
    const context = Object.freeze({
      nodeId,
      actionId: match.binding.actionId,
      commandId: match.binding.commandId,
      inputRoute: input.kind,
      ...(input.kind === "keyboard"
        ? {
            ...(input.key === undefined ? {} : { key: input.key }),
            modifiers: Object.freeze([...(input.modifiers ?? [])]),
            ...(match.sequence === undefined
              ? {}
              : { sequence: Object.freeze([...match.sequence]) }),
          }
        : input.kind === "pointer"
          ? {
              gesture: input.gesture,
              ...(input.button === undefined ? {} : { button: input.button }),
              ...(input.pointer === undefined ? {} : { pointer: input.pointer }),
            }
          : {}),
      ...(link === undefined ? {} : { link }),
    });
    try {
      await handler(context);
      return success(
        Object.freeze({
          nodeId,
          actionId: match.binding.actionId,
          commandId: match.binding.commandId,
          inputRoute: input.kind,
          ...(link === undefined ? {} : { link }),
        }),
      );
    } catch (cause: unknown) {
      return failure(
        error(
          "action-handler-failed",
          "action.dispatch",
          ["a handler that completes without throwing"],
          [describeCause(cause)],
          "repair the command handler and retry the input",
        ),
      );
    }
  }
}

/**
 * Derive link metadata only from the scene node selected by the binding.
 * This deliberately does not resolve, open, or emit a terminal hyperlink.
 */
export function actionLinkForNode(
  node: SceneSnapshot["nodes"][number],
): UIActionLinkMetadata | undefined {
  const semantics = node.semantics;
  if (semantics?.role !== "link") return undefined;
  const uri = semantics.value;
  if (uri === null || !isSafeHyperlinkUri(uri)) return undefined;
  if (!isSafeLinkDisplay(semantics.name)) return undefined;
  return Object.freeze({ uri, display: semantics.name });
}

/** Shared display boundary for Markdown and app-authored semantic links. */
export function isSafeLinkDisplay(value: unknown): value is string {
  if (typeof value !== "string" || value.length === 0) return false;
  if (value.length > MAX_ACTION_LINK_DISPLAY_LENGTH || value.trim().length === 0) return false;
  return !hasUnsafeLinkDisplayCharacter(value);
}

function hasUnsafeLinkDisplayCharacter(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = value.charCodeAt(index + 1);
      if (Number.isNaN(next) || next < 0xdc00 || next > 0xdfff) return true;
      index += 1;
      continue;
    }
    if (
      (code >= 0xdc00 && code <= 0xdfff) ||
      code < 0x20 ||
      (code >= 0x7f && code <= 0x9f) ||
      code === 0x200e ||
      code === 0x200f ||
      code === 0x2028 ||
      code === 0x2029 ||
      (code >= 0x202a && code <= 0x202e) ||
      (code >= 0x2066 && code <= 0x2069)
    ) {
      return true;
    }
  }
  return false;
}

export type UIActionInput =
  | Readonly<{
      readonly kind: "keyboard";
      readonly key?: string;
      readonly modifiers?: readonly KeyModifier[];
      /** A complete key sequence; `key` is retained for one-stroke callers. */
      readonly sequence?: readonly UIActionKey[];
    }>
  | Readonly<{
      readonly kind: "pointer";
      readonly gesture: "activate" | "context" | "drag" | "scroll";
      readonly button?: "auxiliary" | "primary" | "secondary" | null;
      readonly pointer?: UIPointerActionMetadata;
    }>
  | Readonly<{ readonly kind: "programmatic"; readonly commandId: string }>;

export function createActionRegistry(options: UIActionRegistryOptions = {}): UIActionRegistry {
  return new UIActionRegistry(options);
}

interface BindingMatch {
  readonly binding: ActionBinding;
  readonly sequence?: readonly KeyStroke[];
}

type UIActionKey = string | KeyStroke;

const MODIFIER_ALIASES: Readonly<Record<string, KeyModifier>> = Object.freeze({
  alt: "alt",
  command: "meta",
  control: "control",
  ctrl: "control",
  meta: "meta",
  option: "alt",
  shift: "shift",
});

function matchingBinding(
  bindings: readonly ActionBinding[],
  input: UIActionInput,
  includeDisabled = false,
): BindingMatch | null {
  const inputSignature = input.kind === "keyboard" ? keyboardInputSignature(input) : null;
  for (const binding of bindings) {
    if (binding.disabled && !includeDisabled) continue;
    if (input.kind === "programmatic" && binding.commandId === input.commandId) return { binding };
    if (input.kind === "keyboard" && inputSignature !== null) {
      for (const route of binding.keyboardRoutes) {
        const routeSignature = keyboardRouteSignature(route.keys);
        if (routeSignature !== null && routeSignature.signature === inputSignature.signature) {
          return { binding, sequence: inputSignature.sequence };
        }
      }
    }
    if (
      input.kind === "pointer" &&
      binding.pointerRoutes.some(
        (route) =>
          route.gesture === input.gesture &&
          (route.button === null || route.button === (input.button ?? "primary")),
      )
    ) {
      return { binding };
    }
  }
  return null;
}

function disabledFailure(
  received: readonly string[],
  remedy: string,
): UIActionResult<UIActionDispatch> {
  return failure(
    error(
      "action-disabled",
      "action.dispatch",
      ["an enabled node and action binding"],
      received,
      remedy,
    ),
  );
}

interface KeyboardSignature {
  readonly sequence: readonly KeyStroke[];
  readonly signature: string;
}

function keyboardInputSignature(
  input: Extract<UIActionInput, { readonly kind: "keyboard" }>,
): KeyboardSignature | null {
  if (input.sequence !== undefined) return keyboardSequenceSignature(input.sequence);
  if (input.key === undefined) return null;
  return keyboardSequenceSignature([
    { key: input.key, ...(input.modifiers === undefined ? {} : { modifiers: input.modifiers }) },
  ]);
}

function keyboardRouteSignature(keys: readonly string[]): KeyboardSignature | null {
  return keyboardSequenceSignature(keys);
}

function keyboardSequenceSignature(keys: readonly UIActionKey[]): KeyboardSignature | null {
  if (keys.length === 0 || keys.length > MAX_COMPOSITE_KEY_LENGTH) return null;
  const sequence: KeyStroke[] = [];
  const signatures: string[] = [];
  for (const key of keys) {
    const parsed = actionKeyStroke(key);
    if (parsed === null) return null;
    const normalized = normalizeKeyStroke(parsed);
    if (!normalized.ok) return null;
    const stroke = normalized.value;
    const modifiers = stroke.modifiers ?? [];
    sequence.push(stroke);
    signatures.push(`${modifiers.join("+")}${modifiers.length > 0 ? "+" : ""}${stroke.key}`);
  }
  return Object.freeze({
    sequence: Object.freeze(sequence),
    signature: signatures.join(">"),
  });
}

function actionKeyStroke(value: UIActionKey): KeyStroke | null {
  if (typeof value === "string") return parseKeyString(value);
  const parsed = parseKeyString(value.key);
  if (parsed === null) return null;
  if (parsed.key === value.key) return value;
  const modifiers = [...(parsed.modifiers ?? []), ...(value.modifiers ?? [])];
  if (new Set<KeyModifier>(modifiers).size !== modifiers.length) return null;
  return { key: parsed.key, modifiers };
}

function parseKeyString(value: string): KeyStroke | null {
  if (value.length === 0) return null;
  const token = value.startsWith("{") && value.endsWith("}") ? value.slice(1, -1) : value;
  if (token.length === 0) return null;
  const parts = token.split("+");
  if (parts.length === 1) return { key: actionKeyName(token) };
  const key = parts.at(-1);
  if (key === undefined || key.length === 0) return { key: token };
  const modifiers: KeyModifier[] = [];
  for (const part of parts.slice(0, -1)) {
    const modifierName = part.toLowerCase();
    const modifier = Object.hasOwn(MODIFIER_ALIASES, modifierName)
      ? MODIFIER_ALIASES[modifierName]
      : undefined;
    if (modifier === undefined || modifiers.includes(modifier)) return { key: token };
    modifiers.push(modifier);
  }
  return { key: actionKeyName(key), modifiers };
}

function actionKeyName(value: string): string {
  return value.toLowerCase() === "space" ? " " : value;
}

function isValidActionRegistration(commandId: unknown, handler: unknown): commandId is string {
  return (
    typeof commandId === "string" &&
    COMMAND_PATTERN.test(commandId) &&
    typeof handler === "function"
  );
}

function invalidActionRegistration<Value>(
  commandId: unknown,
  handler: unknown,
): UIActionResult<Value> {
  return failure(
    error(
      "action-invalid-input",
      "action.register",
      ["a stable command ID and function handler"],
      [describeActionInput(commandId), typeof handler],
      "register one bounded handler for the command ID used by a scene binding",
    ),
  );
}

function describeActionInput(value: unknown): string {
  if (typeof value === "string") return value;
  if (value === null) return "<null>";
  return `<${typeof value}>`;
}

function success<Value>(value: Value): UIActionResult<Value> {
  return Object.freeze({ ok: true as const, value });
}

function failure<Value>(errorValue: UIActionError): UIActionResult<Value> {
  return Object.freeze({ ok: false as const, error: errorValue });
}

function error(
  code: UIActionErrorCode,
  operation: string,
  expected: readonly string[],
  received: readonly string[],
  remedy: string,
): UIActionError {
  return Object.freeze({
    code,
    operation,
    expected: Object.freeze([...expected]),
    received: Object.freeze([...received]),
    remedy,
    redacted: true as const,
  });
}

function describeCause(cause: unknown): string {
  try {
    if (cause instanceof Error) {
      return sanitizeSytuiReceiptText(cause.stack ?? cause.message, 65_536);
    }
  } catch {
    return "<unreadable error>";
  }
  return `<${safeErrorName(cause)}>`;
}

function safeErrorName(cause: unknown): string {
  if (cause === null) return "null";
  if (typeof cause !== "object" && typeof cause !== "function") return typeof cause;
  let current: object | null = cause;
  for (let depth = 0; depth < 8 && current !== null; depth += 1) {
    let descriptor: PropertyDescriptor | undefined;
    try {
      descriptor = Object.getOwnPropertyDescriptor(current, "name");
    } catch {
      return "Error";
    }
    if (descriptor !== undefined) {
      if ("value" in descriptor && typeof descriptor.value === "string") {
        return boundedErrorName(descriptor.value);
      }
      if (descriptor.get !== undefined || descriptor.set !== undefined) return "Error";
    }
    try {
      current = Reflect.getPrototypeOf(current);
    } catch {
      return "Error";
    }
  }
  return "Error";
}

function boundedErrorName(value: string): string {
  if (value.length === 0 || value.length > MAX_ERROR_NAME_LENGTH) return "Error";
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index);
    const asciiWord =
      (code >= 0x30 && code <= 0x39) ||
      (code >= 0x41 && code <= 0x5a) ||
      (code >= 0x61 && code <= 0x7a) ||
      code === 0x2e ||
      code === 0x2d ||
      code === 0x5f;
    if (!asciiWord) return "Error";
  }
  return value;
}

class ActionInputError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ActionInputError";
  }
}
