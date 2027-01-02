import {
  MAX_INTERACTION_BINDINGS,
  MAX_INTERACTION_COMMANDS,
  bindingKeys,
  commandsOverlap,
  errorRecord,
  isKnownKeyName,
  pointerSignature,
  sourceRank,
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
import { DEEP_FROZEN, replacementValidations } from "./interaction-prepared-private.ts";
import {
  captureCommandDefinition,
  createCommandLegend,
  freezeStoredCommand,
  snapshotCommandDefinition,
  type CommandLegendEntry,
} from "./interaction-commands-serialization.ts";
import { success, failure } from "../runtime/result.ts";
import { compareOrdinal } from "../runtime/text.ts";
import { append } from "../runtime/append.ts";

const PREPARED_COMMANDS = new WeakMap<
  readonly CommandDefinition[],
  {
    readonly maxBindings: number;
    readonly maxCommands: number;
    readonly commands: readonly StoredCommand[];
    readonly conflicts: readonly CommandConflictDiagnostic[];
  }
>();

interface PreparedDefinition {
  readonly snapshot: CommandDefinition;
  readonly keyboard: readonly string[];
  readonly keyboardSequences: readonly KeyStroke[][];
  readonly pointer: string[];
  readonly stored: StoredCommand;
}

/** A deeply frozen definition is captured and normalised once, however many registries hold it. */
const PREPARED_DEFINITIONS = new WeakMap<CommandDefinition, PreparedDefinition>();

export class CommandRegistryModel {
  #commands = new Map<string, StoredCommand>();
  #order = new Map<string, number>();
  #keyboardIndex: RouteIndex = new Map();
  /** Signature prefix -> commands holding a longer signature that starts with it. */
  #keyboardExtensions: RouteIndex = new Map();
  #pointerIndex: RouteIndex = new Map();
  readonly #conflicts: CommandConflictDiagnostic[] = [];
  readonly #maxCommands: number;
  readonly #maxBindings: number;
  #nextOrder = 0;
  #bindingCount = 0;
  /**
   * Routes of focused-component commands on one node each, with how many commands hold them: a key
   * or gesture resolves to the focused or hit node, so it counts once however many nodes take it.
   */
  #sharedRoutes = new Map<string, number>();
  /** The deeply frozen definition array the registry was last replaced with, until anything else changes it. */
  #source: readonly CommandDefinition[] | null = null;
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
    const known = PREPARED_DEFINITIONS.get(definition);
    let snapshot: CommandDefinition;
    if (known === undefined) {
      const captured = captureCommandDefinition(definition);
      if (!captured.ok) return captured;
      snapshot = captured.value;
      const invalid = invalidCommandDefinition(snapshot);
      if (invalid !== null) return failure(invalid);
    } else snapshot = known.snapshot;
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
          [
            `${this.#commands.size + 1} commands, over the limit of ${this.#maxCommands}, at "${snapshot.title}"`,
          ],
          "remove an unused command before registering another",
        ),
      );
    }
    const bindings = known === undefined ? keyboardBindings(snapshot) : success(known);
    if (!bindings.ok) return bindings;
    const keyboard = [...bindings.value.keyboard];
    const keyboardSequences = [...bindings.value.keyboardSequences];
    const pointer: string[] =
      known?.pointer ?? (snapshot.pointerRoutes ?? []).map(pointerSignature);
    const shared = isPerNode(snapshot);
    const bindingCount = keyboard.length + pointer.length;
    const total =
      this.totalBindingCount() +
      (shared
        ? new Set(routeKeys(keyboard, pointer).filter((route) => !this.#sharedRoutes.has(route)))
            .size
        : bindingCount);
    if (total > this.#maxBindings) {
      return failure(
        errorRecord(
          "interaction-limit-exceeded",
          "interaction.command.register",
          [`at most ${this.#maxBindings} bindings`],
          [`${total} bindings, over the limit of ${this.#maxBindings}, at "${snapshot.title}"`],
          "remove unused bindings before registering another command",
        ),
      );
    }
    const stored =
      known?.stored ?? freezeStoredCommand(snapshot, keyboard, keyboardSequences, pointer);
    const conflicts = this.#conflictsOf(snapshot, keyboard, pointer);
    if (!conflicts.ok) return conflicts;
    append(this.#conflicts, conflicts.value);
    if (known === undefined && DEEP_FROZEN.has(definition)) {
      PREPARED_DEFINITIONS.set(definition, {
        snapshot,
        keyboard,
        keyboardSequences,
        pointer,
        stored,
      });
    }
    this.commit(snapshot.id, stored);
    return success(Object.freeze({ commandId: snapshot.id, bindingCount }));
  }

  /** The conflicts `snapshot` would add; a failure when one is between equal-precedence bindings. */
  #conflictsOf(
    snapshot: CommandDefinition,
    keyboard: readonly string[],
    pointer: readonly string[],
  ): InteractionResult<readonly CommandConflictDiagnostic[]> {
    const pending: CommandConflictDiagnostic[] = [];
    for (const existing of this.#candidates(keyboard, pointer, snapshot.targetId)) {
      const overlaps = commandsOverlap(existing.definition, snapshot);
      const equalRank =
        overlaps && sourceRank(existing.definition.source) === sourceRank(snapshot.source);
      for (const signature of new Set(keyboard)) {
        if (!existing.keyboard.includes(signature)) continue;
        if (equalRank)
          return bindingConflict("keyboard", "key", signature, [
            existing.definition.id,
            snapshot.id,
          ]);
        if (overlaps) {
          pending.push(this.conflict("keyboard", signature, existing.definition, snapshot));
        }
      }
      append(pending, this.keyboardPrefixConflicts(existing.definition, snapshot, keyboard));
      for (const signature of new Set(pointer)) {
        if (!existing.pointer.includes(signature)) continue;
        if (equalRank)
          return bindingConflict("pointer", "gesture", signature, [
            existing.definition.id,
            snapshot.id,
          ]);
        if (overlaps) {
          pending.push(this.conflict("pointer", signature, existing.definition, snapshot));
        }
      }
    }
    return success(pending);
  }

  unregister(commandId: string): InteractionResult<boolean> {
    const stored = this.#commands.get(commandId);
    if (stored === undefined) {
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
    this.#commands.delete(commandId);
    this.#unindex(commandId, stored);
    const kept = this.#conflicts.filter(
      (conflict) => conflict.winner !== commandId && conflict.loser !== commandId,
    );
    this.#conflicts.length = 0;
    append(this.#conflicts, kept);
    this.#source = null;
    this.#revision += 1;
    return success(true);
  }

  replace(definitions: readonly CommandDefinition[]): InteractionResult<boolean> {
    if (definitions === this.#source) return success(true);
    const built = this.#candidate(definitions);
    if (!built.ok) return built;
    const candidate = built.value;
    this.#commands = candidate.#commands;
    this.#order = candidate.#order;
    this.#nextOrder = candidate.#nextOrder;
    this.#keyboardIndex = candidate.#keyboardIndex;
    this.#keyboardExtensions = candidate.#keyboardExtensions;
    this.#pointerIndex = candidate.#pointerIndex;
    this.#bindingCount = candidate.#bindingCount;
    this.#sharedRoutes = candidate.#sharedRoutes;
    this.#conflicts.length = 0;
    append(this.#conflicts, candidate.#conflicts);
    this.#source = DEEP_FROZEN.has(definitions) ? definitions : null;
    this.#revision += 1;
    return success(true);
  }

  /**
   * A registry holding exactly `definitions`. A deeply frozen array is validated once per pair of
   * limits: the verdict depends on nothing else, so later registries re-index its stored commands.
   */
  #candidate(definitions: readonly CommandDefinition[]): InteractionResult<CommandRegistryModel> {
    const candidate = new CommandRegistryModel({
      maxBindings: this.#maxBindings,
      maxCommands: this.#maxCommands,
    });
    const prepared = PREPARED_COMMANDS.get(definitions);
    if (
      prepared !== undefined &&
      prepared.maxBindings === this.#maxBindings &&
      prepared.maxCommands === this.#maxCommands
    ) {
      for (const command of prepared.commands) candidate.commit(command.definition.id, command);
      append(candidate.#conflicts, prepared.conflicts);
      return success(candidate);
    }
    replacementValidations.commands += 1;
    for (const definition of definitions) {
      const registered = candidate.register(definition);
      if (!registered.ok) return registered;
    }
    if (DEEP_FROZEN.has(definitions)) {
      PREPARED_COMMANDS.set(definitions, {
        maxBindings: this.#maxBindings,
        maxCommands: this.#maxCommands,
        commands: candidate.storedCommands(),
        conflicts: [...candidate.#conflicts],
      });
    }
    return success(candidate);
  }
  get(commandId: string): CommandDefinition | undefined {
    const definition = this.#commands.get(commandId)?.definition;
    return definition === undefined ? undefined : snapshotCommandDefinition(definition);
  }

  list(): readonly CommandDefinition[] {
    return Object.freeze(
      [...this.#commands.values()]
        .map((stored) => stored.definition)
        .toSorted((left, right) => compareOrdinal(left.id, right.id))
        .map(snapshotCommandDefinition),
    );
  }

  legend(): readonly CommandLegendEntry[] {
    return createCommandLegend(this.storedCommands());
  }

  diagnostics(): readonly CommandConflictDiagnostic[] {
    return Object.freeze(this.#conflicts.map((diagnostic) => Object.freeze({ ...diagnostic })));
  }

  commit(commandId: string, command: StoredCommand): void {
    const previous = this.#commands.get(commandId);
    if (previous !== undefined) this.#unindex(commandId, previous);
    this.#commands.set(commandId, command);
    this.#index(commandId, command);
    this.#source = null;
    this.#revision += 1;
  }

  totalBindingCount(): number {
    return this.#bindingCount + this.#sharedRoutes.size;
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
        compareOrdinal(incoming.id, existing.id) < 0);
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

  #index(id: string, command: StoredCommand): void {
    this.#order.set(id, this.#nextOrder);
    this.#nextOrder += 1;
    if (isPerNode(command.definition)) {
      for (const route of routeKeys(command.keyboard, command.pointer)) {
        this.#sharedRoutes.set(route, (this.#sharedRoutes.get(route) ?? 0) + 1);
      }
    } else this.#bindingCount += command.keyboard.length + command.pointer.length;
    const target = targetKey(command.definition.targetId);
    for (const signature of command.keyboard) {
      addTo(this.#keyboardIndex, signature, target, id);
      for (const prefix of keyPrefixes(signature))
        addTo(this.#keyboardExtensions, prefix, target, id);
    }
    for (const signature of command.pointer) addTo(this.#pointerIndex, signature, target, id);
  }

  #unindex(id: string, command: StoredCommand): void {
    this.#order.delete(id);
    if (isPerNode(command.definition)) {
      for (const route of routeKeys(command.keyboard, command.pointer)) {
        const holders = this.#sharedRoutes.get(route) ?? 0;
        if (holders > 1) this.#sharedRoutes.set(route, holders - 1);
        else this.#sharedRoutes.delete(route);
      }
    } else this.#bindingCount -= command.keyboard.length + command.pointer.length;
    const target = targetKey(command.definition.targetId);
    for (const signature of command.keyboard) {
      removeFrom(this.#keyboardIndex, signature, target, id);
      for (const prefix of keyPrefixes(signature)) {
        removeFrom(this.#keyboardExtensions, prefix, target, id);
      }
    }
    for (const signature of command.pointer) removeFrom(this.#pointerIndex, signature, target, id);
  }

  /**
   * Existing commands that share a signature or a `>`-prefix relation with the incoming routes and
   * can overlap its target, in registration order.
   */
  #candidates(
    keyboard: readonly string[],
    pointer: readonly string[],
    targetId: CommandDefinition["targetId"],
  ): StoredCommand[] {
    const ids = new Set<string>();
    const target = targetKey(targetId);
    const collect = (index: RouteIndex, signature: string): void => {
      const byTarget = index.get(signature);
      if (byTarget === undefined) return;
      if (target === ANY_TARGET) {
        for (const bucket of byTarget.values()) for (const id of bucket) ids.add(id);
        return;
      }
      for (const key of [target, ANY_TARGET]) {
        for (const id of byTarget.get(key) ?? []) ids.add(id);
      }
    };
    for (const signature of keyboard) {
      collect(this.#keyboardIndex, signature);
      collect(this.#keyboardExtensions, signature);
      for (const prefix of keyPrefixes(signature)) collect(this.#keyboardIndex, prefix);
    }
    for (const signature of pointer) collect(this.#pointerIndex, signature);
    const candidates: { readonly order: number; readonly command: StoredCommand }[] = [];
    for (const id of ids) {
      const command = this.#commands.get(id);
      const order = this.#order.get(id);
      if (command !== undefined && order !== undefined) candidates.push({ order, command });
    }
    return candidates
      .toSorted((left, right) => left.order - right.order)
      .map((entry) => entry.command);
  }
}

/** Signature -> target key -> command IDs; a missing target overlaps every target (`commandsOverlap`). */
type RouteIndex = Map<string, Map<string, Set<string>>>;

const ANY_TARGET = "*";

function keyboardBindings(snapshot: CommandDefinition): InteractionResult<{
  readonly keyboard: string[];
  readonly keyboardSequences: KeyStroke[][];
}> {
  const keyboard: string[] = [];
  const keyboardSequences: KeyStroke[][] = [];
  for (const binding of snapshot.keyboardRoutes ?? []) {
    const sequence: KeyStroke[] = [];
    for (const stroke of bindingKeys(binding)) {
      const normalized = normalizeKeyStroke(stroke);
      if (!normalized.ok) return normalized;
      if (!isKnownKeyName(normalized.value.key)) {
        return failure(
          errorRecord(
            "interaction-command-invalid",
            "interaction.command.register",
            ["a known key name"],
            [snapshot.id, stroke.key],
            "use a key name such as k, enter, f1 or plus, with modifiers listed separately",
          ),
        );
      }
      sequence.push(normalized.value);
    }
    const signature = keySignature(sequence);
    if (!signature.ok) return signature;
    keyboard.push(signature.value);
    keyboardSequences.push(sequence);
  }
  return success({ keyboard, keyboardSequences });
}

function bindingConflict(
  input: "keyboard" | "pointer",
  choice: "key" | "gesture",
  signature: string,
  commandIds: readonly string[],
): InteractionResult<never> {
  return failure(
    errorRecord(
      "interaction-command-conflict",
      "interaction.command.register",
      [`one command per equal-precedence ${input} binding`],
      [...commandIds, signature],
      `move one command to a different precedence source or ${choice}`,
    ),
  );
}

function targetKey(targetId: CommandDefinition["targetId"]): string {
  return targetId === undefined ? ANY_TARGET : `t${String(targetId)}`;
}

function addTo(index: RouteIndex, signature: string, target: string, id: string): void {
  let byTarget = index.get(signature);
  if (byTarget === undefined) index.set(signature, (byTarget = new Map<string, Set<string>>()));
  const bucket = byTarget.get(target);
  if (bucket === undefined) byTarget.set(target, new Set([id]));
  else bucket.add(id);
}

function removeFrom(index: RouteIndex, signature: string, target: string, id: string): void {
  const byTarget = index.get(signature);
  const bucket = byTarget?.get(target);
  if (byTarget === undefined || bucket === undefined) return;
  bucket.delete(id);
  if (bucket.size > 0) return;
  byTarget.delete(target);
  if (byTarget.size === 0) index.delete(signature);
}

/** Every `>`-delimited proper prefix of a key sequence signature, as `shorterPrefix` reads them. */
function keyPrefixes(signature: string): string[] {
  const prefixes: string[] = [];
  for (let at = signature.indexOf(">"); at >= 0; at = signature.indexOf(">", at + 1)) {
    prefixes.push(signature.slice(0, at));
  }
  return prefixes;
}

function isPerNode(definition: CommandDefinition): boolean {
  return (
    definition.source === "focused-component" &&
    definition.targetId !== undefined &&
    definition.targetId !== null
  );
}

function routeKeys(keyboard: readonly string[], pointer: readonly string[]): string[] {
  return [
    ...keyboard.map((signature) => `key ${signature}`),
    ...pointer.map((signature) => `pointer ${signature}`),
  ];
}
