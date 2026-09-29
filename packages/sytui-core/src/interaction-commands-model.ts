import {
  MAX_INTERACTION_BINDINGS,
  MAX_INTERACTION_COMMANDS,
  bindingKeys,
  commandsOverlap,
  errorRecord,
  failure,
  pointerSignature,
  sourceRank,
  success,
  type CommandConflictDiagnostic,
  type CommandDefinition,
  type CommandRegistration,
  type InteractionResult,
  type KeyStroke,
  type StoredCommand,
} from "./interaction-shared.ts";
import { keySignature, normalizeKeyStroke } from "./interaction-commands-normalization.ts";
import {
  invalidCommandDefinition,
  normalizeLimit,
  shorterPrefix,
} from "./interaction-commands-validation.ts";
import {
  captureCommandDefinition,
  createCommandLegend,
  freezeStoredCommand,
  snapshotCommandDefinition,
  type CommandLegendEntry,
} from "./interaction-commands-serialization.ts";

export class CommandRegistryModel {
  readonly #commands = new Map<string, StoredCommand>();
  readonly #conflicts: CommandConflictDiagnostic[] = [];
  readonly #maxCommands: number;
  readonly #maxBindings: number;
  #revision = 0;

  constructor(
    options: Readonly<{ readonly maxCommands?: number; readonly maxBindings?: number }> = {},
  ) {
    this.#maxCommands = normalizeLimit(options.maxCommands, MAX_INTERACTION_COMMANDS);
    this.#maxBindings = normalizeLimit(options.maxBindings, MAX_INTERACTION_BINDINGS);
  }

  get limits(): Readonly<{ readonly maxBindings: number; readonly maxCommands: number }> {
    return Object.freeze({
      maxBindings: this.#maxBindings,
      maxCommands: this.#maxCommands,
    });
  }

  get size(): number {
    return this.#commands.size;
  }

  get revision(): number {
    return this.#revision;
  }

  storedCommands(): readonly StoredCommand[] {
    return [...this.#commands.values()];
  }

  register(definition: CommandDefinition): InteractionResult<CommandRegistration> {
    const captured = captureCommandDefinition(definition);
    if (!captured.ok) return captured;
    const snapshot = captured.value;
    const invalid = invalidCommandDefinition(snapshot);
    if (invalid !== null) return failure(invalid);
    if (this.#commands.has(snapshot.id)) {
      return failure(
        errorRecord(
          "interaction-command-invalid",
          "interaction.command.register",
          ["an unused command identifier"],
          [snapshot.id],
          "remove the existing command or choose a new stable ID",
        ),
      );
    }
    if (this.#commands.size >= this.#maxCommands) {
      return failure(
        errorRecord(
          "interaction-limit-exceeded",
          "interaction.command.register",
          [`at most ${this.#maxCommands} commands`],
          [String(this.#commands.size + 1)],
          "remove an unused command before registering another",
        ),
      );
    }
    const keyboard: string[] = [];
    const keyboardSequences: KeyStroke[][] = [];
    for (const binding of snapshot.keyboardRoutes ?? []) {
      const sequence: KeyStroke[] = [];
      for (const stroke of bindingKeys(binding)) {
        const normalized = normalizeKeyStroke(stroke);
        if (!normalized.ok) return normalized;
        sequence.push(normalized.value);
      }
      const signature = keySignature(sequence);
      if (!signature.ok) return signature;
      keyboard.push(signature.value);
      keyboardSequences.push(sequence);
    }
    const pointer = (snapshot.pointerRoutes ?? []).map(pointerSignature);
    const bindingCount = keyboard.length + pointer.length;
    if (this.totalBindingCount() + bindingCount > this.#maxBindings) {
      return failure(
        errorRecord(
          "interaction-limit-exceeded",
          "interaction.command.register",
          [`at most ${this.#maxBindings} bindings`],
          [String(this.totalBindingCount() + bindingCount)],
          "remove unused bindings before registering another command",
        ),
      );
    }
    const stored = freezeStoredCommand(snapshot, keyboard, keyboardSequences, pointer);
    const pendingConflicts: CommandConflictDiagnostic[] = [];
    for (const existing of this.#commands.values()) {
      const sameKeyboard = [...new Set(keyboard)].filter((s) => existing.keyboard.includes(s));
      for (const signature of sameKeyboard) {
        if (
          commandsOverlap(existing.definition, snapshot) &&
          sourceRank(existing.definition.source) === sourceRank(snapshot.source)
        ) {
          return failure(
            errorRecord(
              "interaction-command-conflict",
              "interaction.command.register",
              ["one command per equal-precedence keyboard binding"],
              [signature],
              "move one command to a different precedence source or key",
            ),
          );
        }
        if (commandsOverlap(existing.definition, snapshot)) {
          pendingConflicts.push(
            this.conflict("keyboard", signature, existing.definition, snapshot),
          );
        }
      }
      pendingConflicts.push(
        ...this.keyboardPrefixConflicts(existing.definition, snapshot, keyboard),
      );
      const samePointer = [...new Set(pointer)].filter((s) => existing.pointer.includes(s));
      for (const signature of samePointer) {
        if (
          commandsOverlap(existing.definition, snapshot) &&
          sourceRank(existing.definition.source) === sourceRank(snapshot.source)
        ) {
          return failure(
            errorRecord(
              "interaction-command-conflict",
              "interaction.command.register",
              ["one command per equal-precedence pointer binding"],
              [signature],
              "move one command to a different precedence source or gesture",
            ),
          );
        }
        if (commandsOverlap(existing.definition, snapshot)) {
          pendingConflicts.push(this.conflict("pointer", signature, existing.definition, snapshot));
        }
      }
    }
    this.#conflicts.push(...pendingConflicts);
    this.commit(snapshot.id, stored);
    return success(Object.freeze({ commandId: snapshot.id, bindingCount }));
  }

  unregister(commandId: string): InteractionResult<boolean> {
    if (!this.#commands.delete(commandId)) {
      return failure(
        errorRecord(
          "interaction-command-missing",
          "interaction.command.unregister",
          ["an existing command identifier"],
          [commandId],
          "inspect the registry before removing a command",
        ),
      );
    }
    this.#rebuildConflicts();
    this.#revision += 1;
    return success(true);
  }

  replace(definitions: readonly CommandDefinition[]): InteractionResult<boolean> {
    const candidate = new CommandRegistryModel({
      maxBindings: this.#maxBindings,
      maxCommands: this.#maxCommands,
    });
    for (const definition of definitions) {
      const registered = candidate.register(definition);
      if (!registered.ok) return registered;
    }
    this.#commands.clear();
    for (const [key, command] of candidate.#commands) this.#commands.set(key, command);
    this.#conflicts.length = 0;
    this.#conflicts.push(...candidate.#conflicts);
    this.#revision += 1;
    return success(true);
  }

  get(commandId: string): CommandDefinition | undefined {
    const definition = this.#commands.get(commandId)?.definition;
    return definition === undefined ? undefined : snapshotCommandDefinition(definition);
  }

  list(): readonly CommandDefinition[] {
    const definitions: CommandDefinition[] = [];
    for (const stored of this.#commands.values()) {
      let index = definitions.length;
      for (let candidate = 0; candidate < definitions.length; candidate += 1) {
        const current = definitions[candidate];
        if (current !== undefined && stored.definition.id.localeCompare(current.id) < 0) {
          index = candidate;
          break;
        }
      }
      definitions.splice(index, 0, stored.definition);
    }
    return Object.freeze(definitions.map(snapshotCommandDefinition));
  }

  legend(): readonly CommandLegendEntry[] {
    return createCommandLegend(this.storedCommands());
  }

  diagnostics(): readonly CommandConflictDiagnostic[] {
    return Object.freeze(this.#conflicts.map((diagnostic) => Object.freeze({ ...diagnostic })));
  }

  commit(commandId: string, command: StoredCommand): void {
    this.#commands.set(commandId, command);
    this.#revision += 1;
  }

  totalBindingCount(): number {
    let count = 0;
    for (const stored of this.#commands.values())
      count += stored.keyboard.length + stored.pointer.length;
    return count;
  }

  conflict(
    input: "keyboard" | "pointer",
    signature: string,
    existing: CommandDefinition,
    incoming: CommandDefinition,
  ): CommandConflictDiagnostic {
    const incomingWins = sourceRank(incoming.source) > sourceRank(existing.source);
    return Object.freeze({
      input,
      signature,
      winner: incomingWins ? incoming.id : existing.id,
      loser: incomingWins ? existing.id : incoming.id,
      winnerSource: incomingWins ? incoming.source : existing.source,
      loserSource: incomingWins ? existing.source : incoming.source,
    });
  }

  prefixConflict(
    signature: string,
    conflictingSignature: string,
    existing: CommandDefinition,
    incoming: CommandDefinition,
  ): CommandConflictDiagnostic {
    const incomingWins =
      sourceRank(incoming.source) > sourceRank(existing.source) ||
      (sourceRank(incoming.source) === sourceRank(existing.source) &&
        incoming.id.localeCompare(existing.id) < 0);
    return Object.freeze({
      input: "keyboard",
      signature,
      conflictingSignature,
      kind: "prefix" as const,
      winner: incomingWins ? incoming.id : existing.id,
      loser: incomingWins ? existing.id : incoming.id,
      winnerSource: incomingWins ? incoming.source : existing.source,
      loserSource: incomingWins ? existing.source : incoming.source,
    });
  }

  keyboardPrefixConflicts(
    existing: CommandDefinition,
    incoming: CommandDefinition,
    incomingKeyboard: readonly string[],
  ): readonly CommandConflictDiagnostic[] {
    if (!commandsOverlap(existing, incoming)) return [];
    const conflicts: CommandConflictDiagnostic[] = [];
    for (const existingSignature of new Set(this.#commands.get(existing.id)?.keyboard ?? [])) {
      for (const incomingSignature of new Set(incomingKeyboard)) {
        if (existingSignature === incomingSignature) continue;
        const shorter = shorterPrefix(existingSignature, incomingSignature);
        if (shorter === null) continue;
        conflicts.push(
          this.prefixConflict(
            shorter,
            shorter === existingSignature ? incomingSignature : existingSignature,
            existing,
            incoming,
          ),
        );
      }
    }
    return conflicts;
  }

  #rebuildConflicts(): void {
    this.#conflicts.length = 0;
    const values = [...this.#commands.values()];
    for (let leftIndex = 0; leftIndex < values.length; leftIndex += 1) {
      const left = values[leftIndex];
      if (left === undefined) continue;
      for (let rightIndex = leftIndex + 1; rightIndex < values.length; rightIndex += 1) {
        const right = values[rightIndex];
        if (right === undefined) continue;
        for (const signature of new Set(left.keyboard)) {
          if (
            right.keyboard.includes(signature) &&
            commandsOverlap(left.definition, right.definition)
          ) {
            this.#conflicts.push(
              this.conflict("keyboard", signature, left.definition, right.definition),
            );
          }
        }
        if (commandsOverlap(left.definition, right.definition)) {
          for (const leftSignature of new Set(left.keyboard)) {
            for (const rightSignature of new Set(right.keyboard)) {
              if (leftSignature === rightSignature) continue;
              const shorter = shorterPrefix(leftSignature, rightSignature);
              if (shorter === null) continue;
              this.#conflicts.push(
                this.prefixConflict(
                  shorter,
                  shorter === leftSignature ? rightSignature : leftSignature,
                  left.definition,
                  right.definition,
                ),
              );
            }
          }
        }
        for (const signature of new Set(left.pointer)) {
          if (
            right.pointer.includes(signature) &&
            commandsOverlap(left.definition, right.definition)
          ) {
            this.#conflicts.push(
              this.conflict("pointer", signature, left.definition, right.definition),
            );
          }
        }
      }
    }
  }
}
