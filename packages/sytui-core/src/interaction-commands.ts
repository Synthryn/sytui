import { commandAdmission, checkInteractionAdmission } from "./interaction-admission-private.ts";
import {
  errorRecord,
  failure,
  pointerSignature,
  success,
  validateArguments,
  type CommandConflictDiagnostic,
  type CommandContext,
  type CommandDefinition,
  type CommandInput,
  type CommandInvocation,
  type CommandRegistration,
  type InteractionResult,
  type KeyStroke,
  type PointerEventMetadata,
  type StoredCommand,
} from "./interaction-shared.ts";
import {
  createKeymapLayers,
  createLegendMetadata,
  inspectKeymap,
  type CommandKeymapInspection,
  type CommandKeymapLayer,
  type CommandLegendMetadata,
} from "./interaction-keymap.ts";
import { normalizePointerMetadata } from "./interaction-pointer-metadata.ts";
import { hasPointerRoute as hasStructuralPointerRoute } from "./interaction-pointer-routes.ts";
import { CommandRegistryModel } from "./interaction-commands-model.ts";
import { keySignature, normalizeKeyStroke } from "./interaction-commands-normalization.ts";
import {
  allowedInCommandContext,
  commandIncluded,
  compareStoredCommandPriority,
  keyboardRouteMatches,
  validateContextPredicate,
} from "./interaction-commands-validation.ts";
import { serializeCommandInvocation } from "./interaction-commands-serialization.ts";

export { keySignature, normalizeKeyStroke };

export class CommandRegistry {
  readonly #model: CommandRegistryModel;

  constructor(
    options: Readonly<{ readonly maxCommands?: number; readonly maxBindings?: number }> = {},
  ) {
    this.#model = new CommandRegistryModel(options);
  }

  get limits(): Readonly<{ readonly maxBindings: number; readonly maxCommands: number }> {
    return this.#model.limits;
  }

  get size(): number {
    return this.#model.size;
  }

  /** Monotonic route revision used by hosts that cache derived dispatch state. */
  get revision(): number {
    return this.#model.revision;
  }

  register(definition: CommandDefinition): InteractionResult<CommandRegistration> {
    return this.#model.register(definition);
  }

  unregister(commandId: string): InteractionResult<boolean> {
    return this.#model.unregister(commandId);
  }

  private commit(commandId: string, command: StoredCommand): void {
    this.#model.commit(commandId, command);
  }

  /**
   * Validate and atomically replace the command routes for a rendered scene.
   * The candidate registry is built off to the side, so a malformed route or
   * conflict leaves the currently dispatchable registry untouched.
   */
  replace(definitions: readonly CommandDefinition[]): InteractionResult<boolean> {
    return this.#model.replace(definitions);
  }

  get(commandId: string): CommandDefinition | undefined {
    return this.#model.get(commandId);
  }

  list(): readonly CommandDefinition[] {
    return this.#model.list();
  }

  /** Return deterministic keyboard entries suitable for a visible shortcut legend. */
  legend(): readonly Readonly<{
    readonly commandId: string;
    readonly label: string;
    readonly keys: readonly string[];
    readonly disabled: boolean;
  }>[] {
    return this.#model.legend();
  }

  legendMetadata(context?: CommandContext): readonly CommandLegendMetadata[] {
    return createLegendMetadata(this.#model.storedCommands(), context);
  }

  layers(context?: CommandContext): readonly CommandKeymapLayer[] {
    return createKeymapLayers(this.#model.storedCommands(), context);
  }

  inspect(context?: CommandContext): CommandKeymapInspection {
    return inspectKeymap(
      this.#model.revision,
      this.#model.storedCommands(),
      this.diagnostics(),
      context,
    );
  }

  keymap(context?: CommandContext): CommandKeymapInspection {
    return this.inspect(context);
  }

  /**
   * Return whether a pointer route is structurally available for a target.
   *
   * Pointer capture uses this before the first motion sample so a drag can
   * leave its original hit region without making a speculative command
   * invocation. Dynamic context predicates remain deferred to dispatch.
   */
  hasPointerRoute(
    gesture: Parameters<typeof hasStructuralPointerRoute>[1],
    button: Parameters<typeof hasStructuralPointerRoute>[2],
    targetId: Parameters<typeof hasStructuralPointerRoute>[3],
    context: CommandContext,
  ): boolean {
    return hasStructuralPointerRoute(
      this.#model.storedCommands(),
      gesture,
      button,
      targetId,
      context,
      allowedInCommandContext,
    );
  }

  diagnostics(): readonly CommandConflictDiagnostic[] {
    return this.#model.diagnostics();
  }

  /**
   * Return commands that can participate in a keyboard route for this focus
   * context. Dynamic predicates remain part of dispatch so they are evaluated
   * exactly once when a complete sequence resolves.
   */
  eligibleKeyboardCommandIds(context: CommandContext): readonly string[] {
    const ids: string[] = [];
    for (const stored of this.#model.storedCommands()) {
      const definition = stored.definition;
      if (
        definition.disabled === true ||
        stored.keyboard.length === 0 ||
        !allowedInCommandContext(definition, context) ||
        (definition.targetId !== undefined && definition.targetId !== context.focusedNodeId)
      ) {
        continue;
      }
      ids.push(definition.id);
    }
    ids.sort((left, right) => left.localeCompare(right));
    return Object.freeze(ids);
  }

  /** Resolve keyboard predicates once so composite prefix routing and dispatch share one receipt. */
  resolveEligibleKeyboardCommandIds(
    context: CommandContext,
    sequences: readonly (readonly KeyStroke[])[] = [],
    allowPrefixes = false,
  ): InteractionResult<readonly string[]> {
    const signatures: string[] = [];
    for (const sequence of sequences) {
      const signature = keySignature(sequence);
      if (!signature.ok) return signature;
      signatures.push(signature.value);
    }
    const ids: string[] = [];
    for (const stored of this.#model.storedCommands()) {
      const definition = stored.definition;
      if (
        definition.disabled === true ||
        stored.keyboard.length === 0 ||
        !allowedInCommandContext(definition, context) ||
        (definition.targetId !== undefined && definition.targetId !== context.focusedNodeId)
      ) {
        continue;
      }
      // Route matching must happen before the dynamic predicate. Besides
      // avoiding needless work, this keeps a faulty command on another key
      // from poisoning the route currently being resolved.
      if (!keyboardRouteMatches(stored.keyboard, signatures, allowPrefixes)) continue;
      if (definition.contextPredicate !== undefined) {
        const predicate = validateContextPredicate(definition, context);
        if (!predicate.ok) return failure(predicate.error);
        if (!predicate.value) continue;
      }
      ids.push(definition.id);
    }
    ids.sort((left, right) => left.localeCompare(right));
    return success(Object.freeze(ids));
  }

  dispatch(
    input: CommandInput,
    context: CommandContext,
    options: Readonly<{ readonly eligibleCommandIds?: ReadonlySet<string> }> = {},
  ): InteractionResult<CommandInvocation> {
    const admission = commandAdmission(input);
    const admitted = checkInteractionAdmission(admission);
    if (!admitted.ok) return admitted;
    let pointer: PointerEventMetadata | undefined;
    if (input.kind === "pointer" && input.pointer !== undefined) {
      const normalized = normalizePointerMetadata(input.pointer);
      if (!normalized.ok) return failure(normalized.error);
      pointer = normalized.value;
    }
    const candidates: StoredCommand[] = [];
    for (const stored of this.#model.storedCommands()) {
      if (
        stored.definition.disabled === true ||
        !commandIncluded(stored, options.eligibleCommandIds)
      )
        continue;
      if (!allowedInCommandContext(stored.definition, context)) continue;
      if (!this.matchesInput(stored, input)) continue;
      if (stored.definition.targetId !== undefined && stored.definition.targetId !== input.targetId)
        continue;
      candidates.push(stored);
    }

    candidates.sort(compareStoredCommandPriority);
    let selected: StoredCommand | undefined;
    for (const candidate of candidates) {
      const allowed = checkInteractionAdmission(admission);
      if (!allowed.ok) return allowed;
      if (
        options.eligibleCommandIds === undefined &&
        candidate.definition.contextPredicate !== undefined
      ) {
        const predicate = validateContextPredicate(candidate.definition, context);
        if (!predicate.ok) return failure(predicate.error);
        const current = checkInteractionAdmission(admission);
        if (!current.ok) return current;
        if (!predicate.value) continue;
      }
      selected = candidate;
      break;
    }
    if (selected === undefined) {
      return failure(
        errorRecord(
          "interaction-command-missing",
          "interaction.command.dispatch",
          ["one enabled command matching the input and context"],
          [input.kind],
          "register a command route or correct the active focus context",
        ),
      );
    }
    const current = checkInteractionAdmission(admission);
    if (!current.ok) return current;
    const argumentsResult = validateArguments(
      selected.definition.argumentSchema,
      input.kind === "programmatic" ? input.arguments : undefined,
    );
    if (!argumentsResult.ok) return argumentsResult;
    return serializeCommandInvocation(input, selected, argumentsResult.value, pointer);
  }

  private matchesInput(stored: StoredCommand, input: CommandInput): boolean {
    if (input.kind === "keyboard") {
      const signature = keySignature(input.sequence);
      return signature.ok && stored.keyboard.includes(signature.value);
    }
    if (input.kind === "pointer") return stored.pointer.includes(pointerSignature(input));
    return stored.definition.id === input.commandId;
  }

  private totalBindingCount(): number {
    return this.#model.totalBindingCount();
  }

  private conflict(
    input: "keyboard" | "pointer",
    signature: string,
    existing: CommandDefinition,
    incoming: CommandDefinition,
  ): CommandConflictDiagnostic {
    return this.#model.conflict(input, signature, existing, incoming);
  }

  private prefixConflict(
    signature: string,
    conflictingSignature: string,
    existing: CommandDefinition,
    incoming: CommandDefinition,
  ): CommandConflictDiagnostic {
    return this.#model.prefixConflict(signature, conflictingSignature, existing, incoming);
  }

  private keyboardPrefixConflicts(
    existing: CommandDefinition,
    incoming: CommandDefinition,
    incomingKeyboard: readonly string[],
  ): readonly CommandConflictDiagnostic[] {
    return this.#model.keyboardPrefixConflicts(existing, incoming, incomingKeyboard);
  }
}
