import {
  MAX_INTERACTION_BINDINGS,
  MAX_INTERACTION_COMMANDS,
  sourceRank,
  type CommandConflictDiagnostic,
  type CommandContext,
  type CommandDefinition,
  type KeyStroke,
  type NodeId,
  type StoredCommand,
} from "./interaction-shared.ts";
import { allowedInCommandContext } from "./interaction-commands-validation.ts";
import { compareOrdinal } from "../runtime/text.ts";

interface CommandLegendRoute {
  readonly signature: string;
  readonly display: string;
  readonly sequence: readonly KeyStroke[];
  readonly multiStroke: boolean;
}

export interface CommandLegendMetadata {
  readonly commandId: string;
  readonly label: string;
  readonly source: CommandDefinition["source"];
  readonly layer: string;
  readonly targetId: NodeId | null | undefined;
  readonly disabled: boolean;
  readonly routes: readonly CommandLegendRoute[];
  readonly active?: boolean;
}

interface CommandKeymapBinding {
  readonly commandId: string;
  readonly source: CommandDefinition["source"];
  readonly layer: string;
  readonly signature: string;
  readonly sequence: readonly KeyStroke[];
  readonly disabled: boolean;
}

export interface CommandKeymapLayer {
  readonly id: string;
  readonly source: CommandDefinition["source"];
  readonly precedence: number;
  readonly active: boolean;
  readonly commandIds: readonly string[];
  readonly bindings: readonly CommandKeymapBinding[];
}

export interface CommandKeymapInspection {
  readonly revision: number;
  readonly layers: readonly CommandKeymapLayer[];
  readonly legend: readonly CommandLegendMetadata[];
  readonly diagnostics: readonly CommandConflictDiagnostic[];
  /** True when an untrusted inspection input exceeded the bounded output budget. */
  readonly truncated: boolean;
}

/** Turns a wire signature into legend labels; malformed or oversized input renders as `?`. */
export function formatKeySignature(signature: string): string {
  if (typeof signature !== "string" || signature.length === 0 || signature.length > 256) {
    return "?";
  }
  const tokens = signature.split(">");
  if (tokens.length > 8 || tokens.some((token) => token.length === 0)) {
    return "?";
  }
  return tokens.map(formatKeySignatureToken).join(" ");
}

export function formatCommandConflict(diagnostic: CommandConflictDiagnostic): string {
  if (diagnostic === null || typeof diagnostic !== "object") return "invalid keymap conflict";
  const route =
    diagnostic.input === "keyboard"
      ? formatKeySignature(diagnostic.signature)
      : formatPointerSignature(diagnostic.signature);
  const conflicting =
    diagnostic.input === "keyboard" && diagnostic.conflictingSignature !== undefined
      ? formatKeySignature(diagnostic.conflictingSignature)
      : undefined;
  if (diagnostic.kind === "prefix" && conflicting !== undefined) {
    return `prefix ${route} overlaps ${conflicting}; ${diagnostic.winner} wins`;
  }
  return `${route} is claimed by ${diagnostic.winner}; ${diagnostic.loser} is shadowed`;
}

const MODIFIER_LABELS: Readonly<Record<string, string>> = {
  control: "Ctrl",
  alt: "Alt",
  shift: "Shift",
  meta: "Meta",
  super: "Super",
};

function formatKeySignatureToken(token: string): string {
  const parts = token.split("+");
  const key = parts.pop();
  if (key === undefined || key.length === 0 || parts.length > 5) return "?";
  const modifiers = parts.map((modifier) =>
    Object.hasOwn(MODIFIER_LABELS, modifier) ? MODIFIER_LABELS[modifier] : "?",
  );
  if (modifiers.includes("?")) return "?";
  const label =
    key.length === 1 ? key.toUpperCase() : `${key.charAt(0).toUpperCase()}${key.slice(1)}`;
  return [...modifiers, label].join("+");
}

export function formatPointerSignature(signature: string): string {
  if (typeof signature !== "string" || signature.length === 0 || signature.length > 256) {
    return "pointer input";
  }
  return signature.replace(":", " ");
}

export function displayKeySequence(sequence: readonly KeyStroke[]): string {
  return sequence.map(displayKeyStroke).join(" ");
}

function displayKeyStroke(stroke: KeyStroke): string {
  const key =
    stroke.key.length === 1
      ? stroke.key.toUpperCase()
      : stroke.key.charAt(0).toUpperCase() + stroke.key.slice(1);
  return [...(stroke.modifiers ?? []).map((modifier) => MODIFIER_LABELS[modifier]), key].join("+");
}

export function createLegendMetadata(
  commands: readonly StoredCommand[],
  context?: CommandContext,
): readonly CommandLegendMetadata[] {
  return buildKeymapSnapshot(commands, context).legend;
}

export function createKeymapLayers(
  commands: readonly StoredCommand[],
  context?: CommandContext,
): readonly CommandKeymapLayer[] {
  return buildKeymapSnapshot(commands, context).layers;
}

interface KeymapSnapshot {
  readonly layers: readonly CommandKeymapLayer[];
  readonly legend: readonly CommandLegendMetadata[];
  readonly truncated: boolean;
}

interface KeymapLayerAccumulator {
  source: CommandDefinition["source"];
  readonly commands: CommandDefinition[];
  readonly bindings: CommandKeymapBinding[];
}

function buildKeymapSnapshot(
  commands: readonly StoredCommand[],
  context?: CommandContext,
): KeymapSnapshot {
  const grouped = new Map<string, KeymapLayerAccumulator>();
  const legend: CommandLegendMetadata[] = [];
  const activeByCommand = context === undefined ? undefined : new Map<string, boolean>();
  let bindingCount = 0;
  let truncated = false;
  for (let commandIndex = 0; commandIndex < commands.length; commandIndex += 1) {
    if (commandIndex >= MAX_INTERACTION_COMMANDS) {
      truncated = true;
      break;
    }
    const stored = commands[commandIndex];
    if (stored === undefined) continue;
    const active = context === undefined ? undefined : commandIsActive(stored.definition, context);
    activeByCommand?.set(stored.definition.id, active === true);
    const layer = commandLayer(stored.definition);
    const group = grouped.get(layer);
    const target = group ?? {
      source: stored.definition.source,
      commands: [],
      bindings: [],
    };
    if (sourceRank(stored.definition.source) > sourceRank(target.source)) {
      target.source = stored.definition.source;
    }
    target.commands.push(stored.definition);
    const routes: CommandLegendRoute[] = [];
    for (let index = 0; index < stored.keyboard.length; index += 1) {
      const signature = stored.keyboard[index];
      const sequence = stored.keyboardSequences?.[index];
      if (signature === undefined || sequence === undefined) continue;
      if (bindingCount >= MAX_INTERACTION_BINDINGS) {
        truncated = true;
        break;
      }
      const copiedSequence = cloneKeySequence(sequence);
      routes.push(
        Object.freeze({
          signature,
          display: displayKeySequence(copiedSequence),
          sequence: copiedSequence,
          multiStroke: copiedSequence.length > 1,
        }),
      );
      target.bindings.push(
        Object.freeze({
          commandId: stored.definition.id,
          source: stored.definition.source,
          layer,
          signature,
          sequence: copiedSequence,
          disabled: stored.definition.disabled === true,
        }),
      );
      bindingCount += 1;
    }
    grouped.set(layer, target);
    if (routes.length > 0) {
      routes.sort((left, right) => compareOrdinal(left.signature, right.signature));
      legend.push(
        Object.freeze({
          commandId: stored.definition.id,
          label: stored.definition.title,
          source: stored.definition.source,
          layer,
          targetId: stored.definition.targetId,
          disabled: stored.definition.disabled === true,
          routes: Object.freeze(routes),
          ...(context === undefined ? {} : { active: active === true }),
        }),
      );
    }
    if (truncated) break;
  }
  const layers: CommandKeymapLayer[] = [];
  for (const [id, group] of grouped) {
    group.commands.sort((left, right) => compareOrdinal(left.id, right.id));
    group.bindings.sort((left, right) => {
      const commandOrder = compareOrdinal(left.commandId, right.commandId);
      return commandOrder === 0 ? compareOrdinal(left.signature, right.signature) : commandOrder;
    });
    const active =
      context === undefined ||
      group.commands.some((definition) => activeByCommand?.get(definition.id) === true);
    layers.push(
      Object.freeze({
        id,
        source: group.source,
        precedence: sourceRank(group.source),
        active,
        commandIds: Object.freeze(group.commands.map((definition) => definition.id)),
        bindings: Object.freeze([...group.bindings]),
      }),
    );
  }
  layers.sort(
    (left, right) => right.precedence - left.precedence || compareOrdinal(left.id, right.id),
  );
  legend.sort((left, right) => compareOrdinal(left.commandId, right.commandId));
  return Object.freeze({
    layers: Object.freeze(layers),
    legend: Object.freeze(legend),
    truncated,
  });
}

export function inspectKeymap(
  revision: number,
  commands: readonly StoredCommand[],
  diagnostics: readonly CommandConflictDiagnostic[],
  context?: CommandContext,
): CommandKeymapInspection {
  const snapshot = buildKeymapSnapshot(commands, context);
  const boundedDiagnostics = diagnostics
    .slice(0, MAX_INTERACTION_BINDINGS)
    .map((diagnostic) => Object.freeze({ ...diagnostic }));
  return Object.freeze({
    revision,
    layers: snapshot.layers,
    legend: snapshot.legend,
    diagnostics: Object.freeze(boundedDiagnostics),
    truncated: snapshot.truncated || diagnostics.length > boundedDiagnostics.length,
  });
}

function cloneKeySequence(sequence: readonly KeyStroke[]): readonly KeyStroke[] {
  return Object.freeze(
    sequence.map((stroke) =>
      Object.freeze({
        key: stroke.key,
        modifiers: Object.freeze([...(stroke.modifiers ?? [])]),
      }),
    ),
  );
}

function commandLayer(definition: CommandDefinition): string {
  return definition.layer ?? definition.source;
}

function commandIsActive(definition: CommandDefinition, context: CommandContext): boolean {
  if (definition.disabled === true || !allowedInCommandContext(definition, context)) return false;
  if (definition.targetId !== undefined && definition.targetId !== context.focusedNodeId) {
    return false;
  }
  if (definition.contextPredicate !== undefined) {
    try {
      if (!definition.contextPredicate(context)) return false;
    } catch {
      // A throwing predicate must not show the command as actionable in legends.
      return false;
    }
  }
  return true;
}
