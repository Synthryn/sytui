import { CommandRegistry, normalizeKeyStroke } from "./interaction-commands.ts";
import { normalizeModifierAlias } from "./interaction-commands-normalization.ts";
import {
  errorRecord,
  isKnownKeyName,
  MAX_COMPOSITE_KEY_LENGTH,
  MAX_INTERACTION_BINDINGS,
  MAX_INTERACTION_COMMANDS,
  validIdentifier,
  isCommandSource,
  type CommandContext,
  type CommandDefinition,
  type InteractionResult,
  type KeyModifier,
  type KeyStroke,
} from "./interaction-shared.ts";
import { displayKeySequence, type CommandKeymapInspection } from "./interaction-keymap.ts";
import { success, failure } from "../runtime/result.ts";
import { isUnknownArray } from "../runtime/guards.ts";

const MAX_KEYMAP_SOURCE_LENGTH = 256;
const MAX_KEYMAP_TOKEN_LENGTH = 64;
export const MAX_KEYMAP_LAYERS = 256;

export type KeymapCommandSpec = Omit<CommandDefinition, "keyboardRoutes"> & {
  readonly keys: string | readonly string[];
};

interface KeymapLayerSpec {
  readonly id: string;
  readonly commands: readonly KeymapCommandSpec[];
}

interface KeymapDocument {
  readonly layers: readonly KeymapLayerSpec[];
}

export type KeymapInput = readonly KeymapCommandSpec[] | KeymapDocument;

type RegistryInspectionContext = Parameters<CommandRegistry["inspect"]>[0];

export interface KeymapCompileOptions {
  readonly maxCommands?: number;
  readonly maxBindings?: number;
  readonly maxLayers?: number;
  readonly prefixConflicts?: "allow" | "diagnose" | "reject";
}

export interface CompiledKeymap {
  readonly commands: readonly CommandDefinition[];
  readonly inspection: CommandKeymapInspection;
  readonly inspect: (context?: CommandContext) => CommandKeymapInspection;
}

/** Parses a key sequence such as `ctrl+x ctrl+s` or `g g`; `mod` is Command on macOS, Ctrl elsewhere. */
export function parseKeySequence(source: string): InteractionResult<readonly KeyStroke[]> {
  if (typeof source !== "string" || source.trim().length === 0) {
    return invalidKeymap("a non-empty key sequence", source);
  }
  if (source.length > MAX_KEYMAP_SOURCE_LENGTH) {
    return invalidKeymap(`at most ${MAX_KEYMAP_SOURCE_LENGTH} characters`, source);
  }
  const tokens = tokenizeKeySequence(source.trim());
  if (tokens === null) return invalidKeymap("key strokes separated by spaces or >", source);
  if (tokens.length > MAX_COMPOSITE_KEY_LENGTH) {
    return invalidKeymap(`at most ${MAX_COMPOSITE_KEY_LENGTH} key strokes`, String(tokens.length));
  }
  const sequence: KeyStroke[] = [];
  for (const token of tokens) {
    if (token.length === 0 || token.length > MAX_KEYMAP_TOKEN_LENGTH) {
      return invalidKeymap(`key tokens between 1 and ${MAX_KEYMAP_TOKEN_LENGTH} characters`, token);
    }
    const parts = token.split("+");
    const sourceKey = parts.pop();
    if (sourceKey === undefined || sourceKey.length === 0) {
      return invalidKeymap("a key after any modifiers (write plus for the + key)", token);
    }
    const modifiers: KeyModifier[] = [];
    for (const part of parts) {
      const modifier = normalizeModifierAlias(part);
      if (modifier === undefined) {
        return invalidKeymap("ctrl, alt, meta, super, cmd, mod, or shift modifiers", part);
      }
      if (modifiers.includes(modifier)) {
        return invalidKeymap("unique key modifiers", token);
      }
      modifiers.push(modifier);
    }
    const name = sourceKey.toLowerCase();
    // `Ctrl+K` is how shortcuts are written and means the K key; only a lone `G` means Shift+G.
    const typed = modifiers.length > 0 && sourceKey.length === 1 ? name : sourceKey;
    const key = name === "leader" || name === "<leader>" ? "space" : typed;
    if (!isKnownKeyName(key)) {
      return invalidKeymap(
        "a key name such as k, enter, f1 or plus, joined to modifiers by +",
        token,
      );
    }
    const normalized = normalizeKeyStroke({ key, modifiers });
    if (!normalized.ok) return normalized;
    sequence.push(normalized.value);
  }
  return success(Object.freeze(sequence));
}

export function formatKeySequence(sequence: readonly KeyStroke[]): InteractionResult<string> {
  if (!isKeyStrokeArray(sequence)) {
    return invalidKeymap("an array of key strokes", typeof sequence);
  }
  if (sequence.length === 0 || sequence.length > MAX_COMPOSITE_KEY_LENGTH) {
    return invalidKeymap(
      `between 1 and ${MAX_COMPOSITE_KEY_LENGTH} key strokes`,
      String(sequence.length),
    );
  }
  const parsed: KeyStroke[] = [];
  for (const stroke of sequence) {
    const normalized = normalizeKeyStroke(stroke);
    if (!normalized.ok) return normalized;
    parsed.push(normalized.value);
  }
  return success(displayKeySequence(parsed));
}

/** All or nothing, under the same conflict and resource limits dispatch uses. */
export function compileKeymap(
  input: KeymapInput,
  options: KeymapCompileOptions = {},
): InteractionResult<CompiledKeymap> {
  if (!isKeymapCompileOptions(options)) {
    return invalidKeymap("bounded keymap compile options", describeReceived(options));
  }
  const flattened = flattenKeymapInput(input, options.maxLayers);
  if (!flattened.ok) return flattened;
  const specs = flattened.value;
  if (specs.length > MAX_INTERACTION_COMMANDS) {
    return invalidKeymap(`at most ${MAX_INTERACTION_COMMANDS} commands`, String(specs.length));
  }
  const commands: CommandDefinition[] = [];
  let bindingCount = 0;
  const ids = new Set<string>();
  for (const spec of specs) {
    const fault = commandFault(spec);
    if (fault !== undefined) return fault;
    if (ids.has(spec.id)) {
      return invalidKeymap("unique command identifiers", spec.id, "give each command its own id");
    }
    ids.add(spec.id);
    const rawKeys = typeof spec.keys === "string" ? [spec.keys] : spec.keys;
    const keyboardRoutes: { readonly sequence: readonly KeyStroke[] }[] = [];
    for (const rawKey of rawKeys) {
      const parsed = parseKeySequence(rawKey);
      if (!parsed.ok) {
        const { error } = parsed;
        return failure({ ...error, received: [spec.id, rawKey, ...error.received] });
      }
      keyboardRoutes.push(Object.freeze({ sequence: parsed.value }));
      bindingCount += 1;
      if (bindingCount > MAX_INTERACTION_BINDINGS) {
        return invalidKeymap(`at most ${MAX_INTERACTION_BINDINGS} bindings`, String(bindingCount));
      }
    }
    commands.push(Object.freeze(commandFromSpec(spec, Object.freeze(keyboardRoutes))));
  }
  const registry = new CommandRegistry(options);
  const replaced = registry.replace(commands);
  if (!replaced.ok) return replaced;
  const inspection = registry.inspect();
  const prefixConflict = inspection.diagnostics.find(
    (diagnostic) => diagnostic.input === "keyboard" && diagnostic.kind === "prefix",
  );
  if ((options.prefixConflicts ?? "reject") === "reject" && prefixConflict !== undefined) {
    return failure(
      errorRecord(
        "interaction-command-conflict",
        "interaction.keymap.compile",
        ["routes without an exact/prefix overlap"],
        [
          prefixConflict.winner,
          prefixConflict.loser,
          prefixConflict.signature,
          prefixConflict.conflictingSignature ?? "",
        ],
        "choose a distinct route or set prefixConflicts to diagnose",
      ),
    );
  }
  return success(
    Object.freeze({
      commands: registry.list(),
      inspection,
      inspect: (context?: RegistryInspectionContext): CommandKeymapInspection =>
        registry.inspect(context),
    }),
  );
}

function tokenizeKeySequence(source: string): readonly string[] | null {
  const tokens: string[] = [];
  let token = "";
  let angleDepth = 0;
  const push = (): boolean => {
    if (token.length === 0) return false;
    tokens.push(token);
    token = "";
    return true;
  };
  for (const character of source) {
    if (/\s/u.test(character)) {
      if (token.length > 0 && !push()) return null;
      continue;
    }
    if (character === "<") {
      angleDepth += 1;
      if (angleDepth > 1) return null;
      token += character;
      continue;
    }
    if (character === ">") {
      if (angleDepth > 0) {
        angleDepth = 0;
        token += character;
        continue;
      }
      if (!push()) return null;
      continue;
    }
    token += character;
    if (token.length > MAX_KEYMAP_TOKEN_LENGTH) return null;
  }
  if (angleDepth !== 0 || !push()) return null;
  return Object.freeze(tokens);
}

function flattenKeymapInput(
  input: KeymapInput,
  requestedMaxLayers: number | undefined,
): InteractionResult<readonly KeymapCommandSpec[]> {
  if (isKeymapCommandArray(input)) {
    return success(Object.freeze([...input]));
  }
  if (!isKeymapDocument(input) || input.layers.length > MAX_KEYMAP_LAYERS) {
    return invalidKeymap(`at most ${MAX_KEYMAP_LAYERS} named layers`, describeReceived(input));
  }
  const maxLayers = boundedLayerLimit(requestedMaxLayers);
  if (input.layers.length > maxLayers) {
    return invalidKeymap(`at most ${maxLayers} named layers`, String(input.layers.length));
  }
  const ids = new Set<string>();
  const specs: KeymapCommandSpec[] = [];
  for (const layer of input.layers) {
    if (
      layer === null ||
      typeof layer !== "object" ||
      typeof layer.id !== "string" ||
      !validIdentifier(layer.id) ||
      !isUnknownArray(layer.commands)
    ) {
      return invalidKeymap(
        "named layers with valid IDs and command arrays",
        describeReceived(layer),
        "give each layer an id and a commands array",
      );
    }
    if (ids.has(layer.id)) {
      return invalidKeymap(
        "unique named layer identifiers",
        layer.id,
        "give each layer its own id",
      );
    }
    ids.add(layer.id);
    for (const command of layer.commands) {
      const fault = commandFault(command);
      if (fault !== undefined) return fault;
      if (command.layer !== undefined && command.layer !== layer.id) {
        return invalidKeymap("commands whose layer matches the containing layer", command.id);
      }
      specs.push(
        Object.freeze({
          ...command,
          layer: layer.id,
        }),
      );
      if (specs.length > MAX_INTERACTION_COMMANDS) {
        return invalidKeymap(`at most ${MAX_INTERACTION_COMMANDS} commands`, String(specs.length));
      }
    }
  }
  return success(Object.freeze(specs));
}

function boundedLayerLimit(value: number | undefined): number {
  if (value === undefined || !Number.isFinite(value)) return MAX_KEYMAP_LAYERS;
  return Math.min(MAX_KEYMAP_LAYERS, Math.max(1, Math.floor(value)));
}

const isIdentifier = (entry: unknown): boolean =>
  typeof entry === "string" && validIdentifier(entry);

/** What is wrong with a command: the field, by name, and the command it is missing from. */
function commandFault(value: unknown): InteractionResult<never> | undefined {
  if (value === null || typeof value !== "object") {
    return invalidKeymap(
      "a command with id, title, source and keys",
      describeReceived(value),
      "pass each command as an object",
    );
  }
  const candidate = (field: string): unknown => Reflect.get(value, field);
  const id = candidate("id");
  const fault = (field: string, expected: string): InteractionResult<never> =>
    failure(
      errorRecord(
        "interaction-command-invalid",
        "interaction.keymap.parse",
        [`${field}: ${expected}`],
        [
          typeof id === "string" ? id : "a command without an id",
          `${candidate(field) === undefined ? "no" : "an unusable"} ${field}`,
        ],
        `give the command ${field === "id" ? "an" : "a"} ${field}`,
      ),
    );
  if (!isIdentifier(id)) return fault("id", "letters, digits and @._:+/-, at most 128");
  const title = candidate("title");
  const keys = candidate("keys");
  if (typeof title !== "string" || title.length === 0 || title.length > 256) {
    return fault("title", "a text of 1 to 256 characters");
  }
  if (!isCommandSource(candidate("source"))) {
    return fault("source", '"application", "focused-component" or another command source');
  }
  for (const field of ["layer", "contextDomain", "focusScopeId"] as const) {
    const entry = candidate(field);
    if (entry === undefined || (field === "focusScopeId" && entry === null)) continue;
    if (!isIdentifier(entry)) return fault(field, "an identifier");
  }
  if (
    typeof keys === "string" ||
    (Array.isArray(keys) && keys.every((key) => typeof key === "string"))
  ) {
    return undefined;
  }
  return fault("keys", 'a key sequence such as "ctrl+s", or a list of them');
}

function isKeymapDocument(value: unknown): value is KeymapDocument {
  if (value === null || typeof value !== "object") return false;
  return isUnknownArray(Reflect.get(value, "layers"));
}

function isKeymapCompileOptions(value: unknown): value is KeymapCompileOptions {
  if (value === null || typeof value !== "object") return false;
  const candidate = value as {
    readonly maxCommands?: unknown;
    readonly maxBindings?: unknown;
    readonly maxLayers?: unknown;
    readonly prefixConflicts?: unknown;
  };
  const maxCommands = candidate.maxCommands;
  const maxBindings = candidate.maxBindings;
  const maxLayers = candidate.maxLayers;
  const prefixConflicts = candidate.prefixConflicts;
  return (
    (maxCommands === undefined || typeof maxCommands === "number") &&
    (maxBindings === undefined || typeof maxBindings === "number") &&
    (maxLayers === undefined || typeof maxLayers === "number") &&
    (prefixConflicts === undefined ||
      prefixConflicts === "allow" ||
      prefixConflicts === "diagnose" ||
      prefixConflicts === "reject")
  );
}

function isKeymapCommandArray(value: KeymapInput): value is readonly KeymapCommandSpec[] {
  return isUnknownArray(value);
}

function isKeyStrokeArray(value: unknown): value is readonly KeyStroke[] {
  if (!isUnknownArray(value)) return false;
  for (const item of value) {
    if (!isKeyStrokeValue(item)) return false;
  }
  return true;
}

function isKeyStrokeValue(value: unknown): value is KeyStroke {
  if (value === null || typeof value !== "object") return false;
  return typeof Reflect.get(value, "key") === "string";
}

function commandFromSpec(
  spec: KeymapCommandSpec,
  keyboardRoutes: readonly { readonly sequence: readonly KeyStroke[] }[],
): CommandDefinition {
  return {
    id: spec.id,
    title: spec.title,
    source: spec.source,
    keyboardRoutes,
    ...(spec.actionId === undefined ? {} : { actionId: spec.actionId }),
    ...(spec.layer === undefined ? {} : { layer: spec.layer }),
    ...(spec.focusScopeId === undefined ? {} : { focusScopeId: spec.focusScopeId }),
    ...(spec.targetId === undefined ? {} : { targetId: spec.targetId }),
    ...(spec.contextDomain === undefined ? {} : { contextDomain: spec.contextDomain }),
    ...(spec.contextPredicate === undefined ? {} : { contextPredicate: spec.contextPredicate }),
    ...(spec.argumentSchema === undefined ? {} : { argumentSchema: spec.argumentSchema }),
    ...(spec.pointerRoutes === undefined ? {} : { pointerRoutes: spec.pointerRoutes }),
    ...(spec.disabled === undefined ? {} : { disabled: spec.disabled }),
  };
}

function invalidKeymap(
  expected: string,
  received: unknown,
  remedy = "use a bounded key sequence such as ctrl+x ctrl+s",
): InteractionResult<never> {
  return failure(
    errorRecord(
      "interaction-command-invalid",
      "interaction.keymap.parse",
      [expected],
      [describeReceived(received)],
      remedy,
    ),
  );
}

function describeReceived(value: unknown): string {
  if (typeof value === "string") return value.slice(0, MAX_KEYMAP_SOURCE_LENGTH);
  if (value === null) return "null";
  return typeof value;
}
