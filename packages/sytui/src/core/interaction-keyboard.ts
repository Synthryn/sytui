import {
  admitInteractionInput,
  admitCommandInput,
  checkInteractionAdmission,
  registerKeyboardBurst,
  interactionAdmission,
  type InteractionAdmission,
} from "./interaction-admission-private.ts";
import { logSuppressedFailure } from "./logging.ts";
import { keySignature, normalizeKeyStroke, type CommandRegistry } from "./interaction-commands.ts";
import {
  type CompositeKeyContract,
  type CompositeKeyDiagnostics,
  type CompositeKeyInspection,
  type CompositeKeyRouter,
} from "./interaction-composite.ts";
import {
  errorRecord,
  describeUnknown,
  MAX_INTERACTION_DEPTH,
  sourceRank,
  isKnownKeyName,
  type CommandContext,
  type CommandDefinition,
  type CommandInvocation,
  type InteractionResult,
  type KeyBinding,
  type KeyStroke,
  type KeyboardUnhandledReason,
  type NodeId,
} from "./interaction-shared.ts";
import type {
  EventDispatchResult,
  EventDispatcher,
  InteractionInput,
} from "./interaction-events.ts";
import { success, failure } from "../runtime/result.ts";
import { compareOrdinal } from "../runtime/text.ts";

export { CompositeKeyRouter } from "./interaction-composite.ts";
export type { CompositeKeyDiagnostics, CompositeKeyInspection } from "./interaction-composite.ts";

export interface KeyboardOutcome {
  readonly targetId: NodeId | null;
  readonly command: CommandInvocation | null;
  readonly event: EventDispatchResult | null;
  readonly handled: boolean;
  /** Present only when the stroke did not match a command route. */
  readonly unhandledReason?: KeyboardUnhandledReason;
}

function unhandledReason(sequence: readonly KeyStroke[]): KeyboardUnhandledReason {
  const key = sequence.at(-1)?.key;
  return key === undefined || !isKnownKeyName(key) ? "unknown-key" : "unmatched-route";
}

function bindingSequence(binding: KeyBinding): readonly KeyStroke[] {
  return binding.sequence ?? binding.keys ?? [];
}

function compareCommandPriority(left: CommandDefinition, right: CommandDefinition): number {
  const rank = sourceRank(right.source) - sourceRank(left.source);
  return rank === 0 ? (left.id < right.id ? -1 : left.id > right.id ? 1 : 0) : rank;
}

function keyboardCommandAllowed(
  definition: CommandDefinition,
  context: CommandContext,
  targetId: NodeId | null = context.focusedNodeId,
): boolean {
  if (definition.disabled === true || (definition.keyboardRoutes?.length ?? 0) === 0) {
    return false;
  }
  if (definition.focusScopeId !== undefined) {
    const activeScope = context.focusScopeId ?? context.modalScopeId;
    if (activeScope !== definition.focusScopeId) return false;
  }
  if (context.modalScopeId !== null) {
    if (definition.source !== "host-safety" && definition.source !== "modal-scope") {
      const targetMatches =
        definition.targetId !== undefined &&
        definition.targetId !== null &&
        definition.targetId === context.focusedNodeId;
      if (!targetMatches) return false;
    }
  }
  return definition.targetId === undefined || definition.targetId === targetId;
}

/** Routes a normalized key sequence through the shared command and event paths. */
export class KeyboardRouter {
  readonly #commands: CommandRegistry;
  readonly #dispatcher: EventDispatcher;
  readonly #composite: CompositeKeyRouter | null;
  #compositeRevision = -1;
  #compositeScopeKey: string | null = null;

  constructor(
    commands: CommandRegistry,
    dispatcher: EventDispatcher,
    composite?: CompositeKeyRouter,
  ) {
    this.#commands = commands;
    this.#dispatcher = dispatcher;
    this.#composite = composite ?? null;
    registerKeyboardBurst(this, (sequence, context, admission) =>
      this.canConsumePrintableBurstAdmitted(sequence, context, admission),
    );
  }

  /** Whether the current context has a modifier-free composite route for a burst. */
  canConsumePrintableBurst(sequence: readonly KeyStroke[], context: CommandContext): boolean {
    const result = this.canConsumePrintableBurstAdmitted(sequence, context);
    return result.ok && result.value;
  }

  private canConsumePrintableBurstAdmitted(
    sequence: readonly KeyStroke[],
    context: CommandContext,
    admission?: InteractionAdmission,
  ): InteractionResult<boolean> {
    const admitted = checkInteractionAdmission(admission);
    if (!admitted.ok) return admitted;
    if (
      this.#composite === null ||
      sequence.length === 0 ||
      !this.focusedTargetAvailable(context.focusedNodeId)
    ) {
      return success(false);
    }
    const requested = keySignature(sequence);
    if (!requested.ok) return success(false);
    const keyboardContext: CommandContext = { ...context, inputRoute: "keyboard" };
    for (const definition of this.#commands.list()) {
      if (!keyboardCommandAllowed(definition, keyboardContext, context.focusedNodeId)) continue;
      for (const binding of definition.keyboardRoutes ?? []) {
        const route = bindingSequence(binding);
        if (route.length <= 1) continue;
        if (route.some((stroke) => (stroke.modifiers?.length ?? 0) > 0)) continue;
        const signature = keySignature(route);
        if (!signature.ok) continue;
        if (
          signature.value !== requested.value &&
          !signature.value.startsWith(`${requested.value}>`)
        ) {
          continue;
        }
        const allowed = checkInteractionAdmission(admission);
        if (!allowed.ok) return allowed;
        if (definition.contextPredicate !== undefined) {
          let eligible: boolean;
          try {
            eligible = definition.contextPredicate(keyboardContext);
          } catch (error: unknown) {
            logSuppressedFailure("sytui.interaction.context-predicate-failed", error);
            continue;
          }
          const current = checkInteractionAdmission(admission);
          if (!current.ok) return current;
          if (!eligible) continue;
        }
        return success(true);
      }
    }
    const current = checkInteractionAdmission(admission);
    return current.ok ? success(false) : current;
  }

  dispatch(
    input: Extract<InteractionInput, { readonly kind: "keyboard" }>,
    context: CommandContext,
  ): InteractionResult<KeyboardOutcome> {
    const admission = interactionAdmission(input);
    const allowed = checkInteractionAdmission(admission);
    if (!allowed.ok) return allowed;
    return this.dispatchAdmitted(input, context, admission);
  }

  private dispatchAdmitted(
    input: Extract<InteractionInput, { readonly kind: "keyboard" }>,
    context: CommandContext,
    admission?: InteractionAdmission,
  ): InteractionResult<KeyboardOutcome> {
    // The caller's context can be retained from a previous pointer or
    // programmatic dispatch. Predicate eligibility must observe the same
    // keyboard route that the final command dispatch receives.
    const keyboardContext: CommandContext = { ...context, inputRoute: "keyboard" };
    const composite = this.synchronizeCompositeRoutes();
    if (!composite.ok) return composite;
    if (this.#composite !== null) {
      const scopeKey = `${context.modalScopeId ?? ""}:${context.focusScopeId ?? ""}:${context.focusedNodeId?.toString() ?? ""}`;
      if (this.#compositeScopeKey !== null && this.#compositeScopeKey !== scopeKey) {
        this.#composite.clearPending();
      }
      this.#compositeScopeKey = scopeKey;
    }
    const focusedNodeId = context.focusedNodeId;
    if (!this.focusedTargetAvailable(focusedNodeId)) {
      this.#composite?.clearPending();
      return success(
        Object.freeze({
          targetId: focusedNodeId,
          command: null,
          event: null,
          handled: false,
          unhandledReason: "no-focused-target",
        }),
      );
    }
    const normalized: KeyStroke[] = [];
    for (const stroke of input.sequence) {
      const result = normalizeKeyStroke(stroke);
      if (!result.ok) return result;
      normalized.push(result.value);
    }
    if (this.#composite !== null && normalized.length !== 1) {
      this.#composite.clearPending();
    }
    const pending = this.#composite?.pending ?? [];
    const eligibility = this.resolveEligibility(
      keyboardContext,
      normalized,
      pending,
      undefined,
      admission,
    );
    if (!eligibility.ok) return eligibility;
    const current = checkInteractionAdmission(admission);
    if (!current.ok) return current;
    const eligibleCommandIds = eligibility.value;
    let commandSequence = normalized;
    if (this.#composite !== null && normalized.length === 1) {
      const stroke = normalized[0];
      if (stroke === undefined) {
        return success(
          Object.freeze({
            targetId: context.focusedNodeId,
            command: null,
            event: null,
            handled: false,
            unhandledReason: "unmatched-route",
          }),
        );
      }
      const progress = this.#composite.advance(stroke, new Set<string>(eligibleCommandIds));
      if (progress.resolution.status === "prefix") {
        return success(
          Object.freeze({
            targetId: context.focusedNodeId,
            command: null,
            event: null,
            handled: true,
          }),
        );
      }
      if (progress.resolution.status === "match") commandSequence = [...progress.sequence];
    }
    const command = this.#commands.dispatch(
      admitCommandInput(
        { kind: "keyboard", sequence: commandSequence, targetId: context.focusedNodeId },
        admission,
      ),
      keyboardContext,
      { eligibleCommandIds: new Set<string>(eligibleCommandIds) },
    );
    if (!command.ok) {
      if (command.error.code === "interaction-command-missing") {
        const bubbled = this.dispatchEscapeToAncestor(
          keyboardContext,
          normalized,
          focusedNodeId,
          admission,
        );
        if (!bubbled.ok) return bubbled;
        if (bubbled.value !== null) return success(bubbled.value);
        return success(
          Object.freeze({
            targetId: context.focusedNodeId,
            command: null,
            event: null,
            handled: false,
            unhandledReason: unhandledReason(normalized),
          }),
        );
      }
      return command;
    }
    return this.dispatchCommandEvent(command.value, commandSequence, admission);
  }

  private dispatchCommandEvent(
    command: CommandInvocation,
    commandSequence: readonly KeyStroke[],
    admission?: InteractionAdmission,
  ): InteractionResult<KeyboardOutcome> {
    const targetId = command.targetId;
    if (targetId === null)
      return success(Object.freeze({ targetId: null, command, event: null, handled: true }));
    const event = this.#dispatcher.dispatch(
      targetId,
      admitInteractionInput(
        {
          kind: "keyboard",
          sequence: commandSequence,
        },
        admission,
      ),
    );
    if (!event.ok) return event;
    return success(
      Object.freeze({
        targetId,
        command,
        event: event.value,
        handled: true,
      }),
    );
  }

  private dispatchEscapeToAncestor(
    context: CommandContext,
    normalized: readonly KeyStroke[],
    focusedNodeId: NodeId | null,
    admission?: InteractionAdmission,
  ): InteractionResult<KeyboardOutcome | null> {
    const stroke = normalized[0];
    if (
      normalized.length !== 1 ||
      stroke === undefined ||
      stroke.key !== "escape" ||
      (stroke.modifiers?.length ?? 0) !== 0 ||
      focusedNodeId === null
    ) {
      return success(null);
    }
    const targets = this.keyboardTargetIds(focusedNodeId);
    if (!targets.ok) return targets;
    const pending = this.#composite?.pending ?? [];
    for (const targetId of targets.value.slice(1)) {
      const eligibility = this.resolveEligibility(
        context,
        normalized,
        pending,
        targetId,
        admission,
      );
      if (!eligibility.ok) return eligibility;
      if (eligibility.value.length === 0) continue;
      const command = this.#commands.dispatch(
        admitCommandInput({ kind: "keyboard", sequence: normalized, targetId }, admission),
        context,
        { eligibleCommandIds: new Set<string>(eligibility.value) },
      );
      if (!command.ok) {
        if (command.error.code === "interaction-command-missing") continue;
        return command;
      }
      return this.dispatchCommandEvent(command.value, normalized, admission);
    }
    return success(null);
  }

  private keyboardTargetIds(focusedNodeId: NodeId): InteractionResult<readonly NodeId[]> {
    const targets: NodeId[] = [];
    const seen = new Set<string>();
    let current: NodeId | null = focusedNodeId;
    while (current !== null) {
      const key = current.toString(10);
      if (seen.has(key) || targets.length >= MAX_INTERACTION_DEPTH) {
        return failure(
          errorRecord(
            "interaction-limit-exceeded",
            "interaction.keyboard.path",
            [`an acyclic target path of at most ${MAX_INTERACTION_DEPTH} nodes`],
            [key],
            "repair the semantic parent chain before dispatching this keyboard input",
          ),
        );
      }
      const target = this.#dispatcher.getTarget(current);
      if (target === undefined || !target.visible || target.disabled) break;
      seen.add(key);
      targets.push(current);
      current = target.parentId;
    }
    return success(Object.freeze(targets));
  }

  private resolveEligibility(
    context: CommandContext,
    normalized: readonly KeyStroke[],
    pending: readonly KeyStroke[],
    targetId: NodeId | null = context.focusedNodeId,
    admission?: InteractionAdmission,
  ): InteractionResult<readonly string[]> {
    const hasPendingStroke = this.#composite !== null && normalized.length === 1;
    if (hasPendingStroke && pending.length > 0) {
      const stroke = normalized[0];
      if (stroke === undefined) return success(Object.freeze([]));

      // Prefer the pending sequence as a whole. A standalone retry route is
      // only relevant after the pending route has no eligible command; this
      // prevents a predicate for an unrelated retry key from poisoning a
      // valid multi-stroke command.
      const pendingResult = this.resolveKeyboardEligibility(
        context,
        [[...pending, stroke]],
        true,
        targetId,
        admission,
      );
      if (!pendingResult.ok || pendingResult.value.length > 0) return pendingResult;
      return this.resolveKeyboardEligibility(context, [normalized], true, targetId, admission);
    }

    // Prefix eligibility only applies while a single stroke is being routed
    // through the composite state machine. An atomic multi-stroke input must
    // match its complete route; considering longer prefixes here can evaluate
    // an unrelated command predicate and poison dispatch.
    return this.resolveKeyboardEligibility(
      context,
      [normalized],
      this.prefixRoutingEnabled(normalized.length),
      targetId,
      admission,
    );
  }

  /**
   * Resolve only routes that can consume the current sequence before running
   * untrusted context predicates. Exact routes win over longer prefixes, so
   * an unavailable prefix cannot poison an otherwise actionable key.
   */
  private resolveKeyboardEligibility(
    context: CommandContext,
    sequences: readonly (readonly KeyStroke[])[],
    allowPrefixes: boolean,
    targetId: NodeId | null = context.focusedNodeId,
    admission?: InteractionAdmission,
  ): InteractionResult<readonly string[]> {
    const signatures: string[] = [];
    for (const sequence of sequences) {
      const signature = keySignature(sequence);
      if (!signature.ok) return signature;
      signatures.push(signature.value);
    }

    const exact = new Map<string, CommandDefinition>();
    const prefixes = new Map<string, CommandDefinition>();
    for (const definition of this.#commands.list()) {
      if (!keyboardCommandAllowed(definition, context, targetId)) continue;
      let exactMatch = false;
      let prefixMatch = false;
      for (const binding of definition.keyboardRoutes ?? []) {
        const route = bindingSequence(binding);
        const signature = keySignature(route);
        if (!signature.ok) return signature;
        for (const requested of signatures) {
          if (signature.value === requested) {
            exactMatch = true;
            continue;
          }
          if (allowPrefixes && signature.value.startsWith(`${requested}>`)) {
            prefixMatch = true;
          }
        }
      }
      // Collect route matches before invoking any context predicate. A
      // command may expose both an exact and a longer route; exact precedence
      // is resolved below, while the same command's predicate is evaluated at
      // most once.
      if (exactMatch) exact.set(definition.id, definition);
      if (prefixMatch) prefixes.set(definition.id, definition);
    }

    const exactIds = new Set<string>(exact.keys());
    const exactResult = this.evaluatePredicates(
      [...exact.values()].toSorted(compareCommandPriority),
      context,
      admission,
    );
    if (!exactResult.ok) return exactResult;
    if (exactResult.value.length > 0 || !allowPrefixes) return exactResult;

    const prefixDefinitions = [...prefixes.values()].filter(
      (definition) => !exactIds.has(definition.id),
    );
    return this.evaluatePredicates(
      prefixDefinitions.toSorted(compareCommandPriority),
      context,
      admission,
    );
  }

  private evaluatePredicates(
    definitions: Iterable<CommandDefinition>,
    context: CommandContext,
    admission?: InteractionAdmission,
  ): InteractionResult<readonly string[]> {
    const ids: string[] = [];
    for (const definition of definitions) {
      const allowed = checkInteractionAdmission(admission);
      if (!allowed.ok) return allowed;
      if (definition.contextPredicate === undefined) {
        ids.push(definition.id);
        break;
      }
      let eligible: boolean;
      try {
        eligible = definition.contextPredicate(context);
      } catch (cause: unknown) {
        return failure(
          errorRecord(
            "interaction-command-invalid",
            "interaction.command.context",
            ["a non-throwing context predicate"],
            [describeUnknown(cause)],
            "repair the command context predicate before dispatch",
          ),
        );
      }
      const current = checkInteractionAdmission(admission);
      if (!current.ok) return current;
      if (eligible) {
        // Dispatch selects one command by source precedence and stable ID.
        // Do not evaluate lower-precedence predicates after a match: a
        // broken command that cannot win this route must not poison it.
        ids.push(definition.id);
        break;
      }
    }
    ids.sort((left, right) => compareOrdinal(left, right));
    return success(Object.freeze(ids));
  }

  private synchronizeCompositeRoutes(): InteractionResult<boolean> {
    if (this.#composite === null) return success(true);
    const revision = this.#commands.revision;
    if (revision === this.#compositeRevision) return success(true);
    // Only chords need the composite router. Eligibility already ranks an exact
    // single key above any chord it starts, so a single-key contract never
    // changes a route; it would only spend the bounded budget (each pressable
    // owns Enter and Space).
    const contracts: CompositeKeyContract[] = [];
    for (const definition of this.#commands.list()) {
      let routeIndex = 0;
      for (const route of definition.keyboardRoutes ?? []) {
        const sequence = route.sequence ?? route.keys ?? [];
        if (sequence.length === 0) continue;
        if (sequence.length > 1) {
          contracts.push({
            id: `${definition.id}:sequence:${routeIndex}`,
            commandId: definition.id,
            sequence,
          });
        }
        routeIndex += 1;
      }
    }
    const replaced = this.#composite.replace(contracts);
    if (!replaced.ok) return replaced;
    this.#compositeRevision = revision;
    return success(true);
  }

  get compositeDiagnostics(): CompositeKeyDiagnostics | null {
    return this.#composite?.diagnostics() ?? null;
  }

  /** Return the immutable leader-key contract snapshot for help and diagnostics UIs. */
  get compositeInspection(): CompositeKeyInspection | null {
    return this.#composite?.inspect() ?? null;
  }

  private prefixRoutingEnabled(sequenceLength: number): boolean {
    if (this.#composite === null) return false;
    return sequenceLength === 1;
  }

  private focusedTargetAvailable(nodeId: NodeId | null): boolean {
    if (nodeId === null) return true;
    const target = this.#dispatcher.getTarget(nodeId);
    return target !== undefined && target.visible && target.focusable && !target.disabled;
  }
}
