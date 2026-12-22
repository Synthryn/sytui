import { commandAdmission, checkInteractionAdmission } from "./interaction-admission-private.ts";
import {
  errorRecord,
  pointerSignature,
  validateArguments,
  type CommandConflictDiagnostic,
  type CommandContext,
  type CommandDefinition,
  type CommandInput,
  type CommandInvocation,
  type CommandRegistration,
  type InteractionResult,
  type PointerEventMetadata,
  type NodeId,
  type PointerButton,
  type PointerGesture,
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
import { CommandRegistryModel } from "./interaction-commands-model.ts";
import { keySignature, normalizeKeyStroke } from "./interaction-commands-normalization.ts";
import {
  allowedInCommandContext,
  commandIncluded,
  compareStoredCommandPriority,
  validateContextPredicate,
} from "./interaction-commands-validation.ts";
import { serializeCommandInvocation } from "./interaction-commands-serialization.ts";
import { failure } from "../runtime/result.ts";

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

  get revision(): number {
    return this.#model.revision;
  }

  register(definition: CommandDefinition): InteractionResult<CommandRegistration> {
    return this.#model.register(definition);
  }

  unregister(commandId: string): InteractionResult<boolean> {
    return this.#model.unregister(commandId);
  }

  replace(definitions: readonly CommandDefinition[]): InteractionResult<boolean> {
    return this.#model.replace(definitions);
  }

  get(commandId: string): CommandDefinition | undefined {
    return this.#model.get(commandId);
  }

  list(): readonly CommandDefinition[] {
    return this.#model.list();
  }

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

  /** Structural only: context predicates run at dispatch, not before a drag's first motion. */
  hasPointerRoute(
    gesture: PointerGesture,
    button: PointerButton,
    targetId: NodeId | null,
    context: CommandContext,
  ): boolean {
    const signature = pointerSignature({ gesture, button });
    return this.#model
      .storedCommands()
      .some(
        ({ definition, pointer }) =>
          definition.disabled !== true &&
          allowedInCommandContext(definition, context) &&
          (definition.targetId === undefined || definition.targetId === targetId) &&
          pointer.includes(signature),
      );
  }

  diagnostics(): readonly CommandConflictDiagnostic[] {
    return this.#model.diagnostics();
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
}
