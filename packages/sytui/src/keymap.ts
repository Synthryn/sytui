import {
  compileKeymap as compileCoreKeymap,
  formatKeySequence as formatCoreKeySequence,
  parseKeySequence as parseCoreKeySequence,
  type KeymapCommandSpec as CoreKeymapCommandSpec,
  type KeymapCompileOptions as CoreKeymapCompileOptions,
  type KeymapInput as CoreKeymapInput,
} from "./core/interaction-keymap-authoring.ts";
import {
  formatKeySignature as formatCoreKeySignature,
  type CommandKeymapInspection,
  formatPointerSignature,
} from "./core/interaction-keymap.ts";
import {
  normalizeKeyStroke,
  normalizeModifierAlias,
} from "./core/interaction-commands-normalization.ts";
import {
  type CommandContext,
  type CommandDefinition,
  type KeyModifier,
  type KeyStroke as CoreKeyStroke,
} from "./core/interaction-shared.ts";
import { SytuiAppError } from "./errors.ts";
import type * as PublicTypes from "./public-types.ts";

const DEFAULT_KEYMAP_TIMEOUT_MS = 1_000;
const MAX_KEYMAP_TIMEOUT_MS = 60_000;

type PublicResult<Value> = PublicTypes.SytuiInteractionResult<Value>;

export interface LiveKeymap<Input = PublicTypes.SytuiCompiledKeymap | null> {
  readonly current: () => PublicTypes.SytuiCompiledKeymap | null;
  readonly replace: (next: Input) => void;
}

/** What `app.setKeymap` accepts: an authored keymap is compiled with the app's `keymapOptions`. */
export type PublicKeymapControl = LiveKeymap<
  PublicTypes.SytuiKeymapInput | PublicTypes.SytuiCompiledKeymap | null
>;

/**
 * Holds the keymap a running app routes with. A replacement takes effect at the next commit, which
 * `republish` requests: keys routed before it use the old commands, keys after it the new ones.
 */
export function createLiveKeymap(
  initial: PublicTypes.SytuiCompiledKeymap | null,
  republish: () => void,
): LiveKeymap {
  let current = initial;
  // The chord router and the transport parser take their deadlines when the app starts.
  const deadlines = keymapTiming(initial);
  return Object.freeze({
    current: () => current,
    replace(next: PublicTypes.SytuiCompiledKeymap | null): void {
      if (next !== null && keymapTiming(next) !== deadlines)
        throw new SytuiAppError({
          code: "SYTUI_KEYMAP_TIMING_CHANGED",
          message: `the replacement keymap's deadlines (${keymapTiming(next)}) differ from the running app's (${deadlines})`,
          remedy: "keep timeoutMs and transportTimeoutMs, or start a new app for new deadlines",
        });
      current = next;
      republish();
    },
  });
}

function keymapTiming(keymap: PublicTypes.SytuiCompiledKeymap | null): string {
  return keymap === null
    ? "the host defaults, as it started without a keymap"
    : `${keymap.timeoutMs}/${keymap.transportTimeoutMs} ms`;
}

export function transportParserLimits(
  keymap: PublicTypes.SytuiCompiledKeymap | null,
): Readonly<{ readonly sequenceTimeoutMs: number }> | undefined {
  return keymap === null
    ? undefined
    : { sequenceTimeoutMs: keymap.transportTimeoutMs ?? keymap.timeoutMs };
}

export function parseKeySequence(
  source: string,
): PublicResult<readonly PublicTypes.SytuiKeyStroke[]> {
  return adaptResult(parseCoreKeySequence(source), (sequence) =>
    Object.freeze(sequence.map(copyKeyStroke)),
  );
}

export function formatKeySequence(
  sequence: readonly PublicTypes.SytuiKeyStroke[],
): PublicResult<string> {
  try {
    return adaptResult(formatCoreKeySequence(sequence), (value) => value);
  } catch (cause: unknown) {
    return publicFailure("SYTUI_KEYMAP_FORMAT_FAILED", "format a key sequence", cause);
  }
}

export function formatKeySignature(signature: string): string {
  return formatCoreKeySignature(signature);
}

export function formatCommandConflict(
  diagnostic: PublicTypes.SytuiKeymapConflictDiagnostic,
): string {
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

export function defineKeymap(
  input: PublicTypes.SytuiKeymapInput,
  options: PublicTypes.SytuiKeymapCompileOptions = {},
): PublicResult<PublicTypes.SytuiCompiledKeymap> {
  return compileKeymap(input, options);
}

export function formatCanonicalKeySequence(
  input: PublicTypes.SytuiKeySequenceInput,
): PublicResult<PublicTypes.SytuiCanonicalKeySequence> {
  const parsed =
    typeof input === "string" ? parseKeySequence(input) : normalizePublicSequence(input);
  if (!parsed.ok) return parsed;
  const sequence = parsed.value;
  const display = formatKeySequence(sequence);
  if (!display.ok) return display;
  return Object.freeze({
    ok: true as const,
    value: Object.freeze({
      input: typeof input === "string" ? input : display.value,
      signature: sequence
        .map((stroke) => {
          const modifiers = stroke.modifiers ?? [];
          return `${modifiers.join("+")}${modifiers.length > 0 ? "+" : ""}${stroke.key}`;
        })
        .join(">"),
      display: display.value,
      sequence,
    }),
  });
}

export function compileKeymap(
  input: PublicTypes.SytuiKeymapInput,
  options: PublicTypes.SytuiKeymapCompileOptions = {},
): PublicResult<PublicTypes.SytuiCompiledKeymap> {
  try {
    const coreOptions: CoreKeymapCompileOptions = {
      ...(options.maxCommands === undefined ? {} : { maxCommands: options.maxCommands }),
      ...(options.maxBindings === undefined ? {} : { maxBindings: options.maxBindings }),
      ...(options.maxLayers === undefined ? {} : { maxLayers: options.maxLayers }),
      ...(options.prefixConflicts === undefined
        ? {}
        : { prefixConflicts: options.prefixConflicts }),
    };
    const compiled = compileCoreKeymap(toCoreInput(input), coreOptions);
    if (!compiled.ok) return failureFromCore(compiled.error);
    const coreValue = compiled.value;
    const timeoutMs = normalizedTimeout(options.timeoutMs);
    const transportTimeoutMs = normalizedTransportTimeout(options.transportTimeoutMs ?? timeoutMs);
    const timeoutProfile = Object.freeze({
      applicationMs: timeoutMs,
      transportMs: transportTimeoutMs,
    });
    const inspect = (
      context?: PublicTypes.SytuiCommandContext,
    ): PublicTypes.SytuiKeymapInspection =>
      toPublicInspection(
        coreValue.inspect(context === undefined ? undefined : toCoreContext(context)),
        timeoutMs,
        transportTimeoutMs,
        timeoutProfile,
        coreValue.commands,
      );
    return Object.freeze({
      ok: true as const,
      value: Object.freeze({
        commands: Object.freeze(coreValue.commands.map(toPublicCommand)),
        inspection: toPublicInspection(
          coreValue.inspection,
          timeoutMs,
          transportTimeoutMs,
          timeoutProfile,
          coreValue.commands,
        ),
        timeoutMs,
        transportTimeoutMs,
        timeoutProfile,
        inspect,
      }),
    });
  } catch (cause: unknown) {
    return publicFailure("SYTUI_KEYMAP_COMPILE_FAILED", "compile an application keymap", cause);
  }
}

function toCoreInput(input: PublicTypes.SytuiKeymapInput): CoreKeymapInput {
  if (isKeymapCommandArray(input)) return Object.freeze(input.map(toCoreCommandSpec));
  return Object.freeze({
    layers: Object.freeze(
      input.layers.map((layer) =>
        Object.freeze({
          id: layer.id,
          commands: Object.freeze(layer.commands.map(toCoreCommandSpec)),
        }),
      ),
    ),
  });
}

function toCoreCommandSpec(spec: PublicTypes.SytuiKeymapCommandSpec): CoreKeymapCommandSpec {
  const contextPredicate = spec.contextPredicate;
  const result: CoreKeymapCommandSpec = {
    id: spec.id,
    title: spec.title,
    source: spec.source,
    keys: typeof spec.keys === "string" ? spec.keys : Object.freeze([...spec.keys]),
    ...(spec.actionId === undefined ? {} : { actionId: spec.actionId }),
    ...(spec.layer === undefined ? {} : { layer: spec.layer }),
    ...(spec.focusScopeId === undefined ? {} : { focusScopeId: spec.focusScopeId }),
    ...(spec.targetId === undefined ? {} : { targetId: spec.targetId }),
    ...(spec.contextDomain === undefined ? {} : { contextDomain: spec.contextDomain }),
    ...(contextPredicate === undefined
      ? {}
      : { contextPredicate: (context: CommandContext): boolean => contextPredicate(context) }),
    ...(spec.argumentSchema === undefined ? {} : { argumentSchema: spec.argumentSchema }),
    ...(spec.pointerRoutes === undefined ? {} : { pointerRoutes: spec.pointerRoutes }),
    ...(spec.disabled === undefined ? {} : { disabled: spec.disabled }),
  };
  return Object.freeze(result);
}

function toCoreContext(context: PublicTypes.SytuiCommandContext): CommandContext {
  return Object.freeze({
    focusedNodeId: context.focusedNodeId,
    modalScopeId: context.modalScopeId,
    ...(context.focusScopeId === undefined ? {} : { focusScopeId: context.focusScopeId }),
    selectedNodeIds: context.selectedNodeIds,
    inputRoute: context.inputRoute,
    ...(context.values === undefined ? {} : { values: context.values }),
  });
}

function normalizePublicSequence(
  input: KeyStrokeInputs,
): PublicResult<readonly PublicTypes.SytuiKeyStroke[]> {
  if (!isKeyStrokeArray(input)) {
    return publicFailure("SYTUI_KEYMAP_CANONICALIZE_FAILED", "canonicalize a key sequence", input);
  }
  const sequence: PublicTypes.SytuiKeyStroke[] = [];
  for (const stroke of input) {
    if (!isPublicKeyStroke(stroke)) {
      return publicFailure(
        "SYTUI_KEYMAP_CANONICALIZE_FAILED",
        "canonicalize a key sequence",
        stroke,
      );
    }
    const normalized = normalizeKeyStroke(toCoreKeyStroke(stroke));
    if (!normalized.ok) return failureFromCore(normalized.error);
    sequence.push(copyKeyStroke(normalized.value));
  }
  return Object.freeze({ ok: true as const, value: Object.freeze(sequence) });
}

function toPublicInspection(
  inspection: CommandKeymapInspection,
  timeoutMs: number,
  transportTimeoutMs: number,
  timeoutProfile: PublicTypes.SytuiKeymapTimeoutProfile,
  commands: readonly CommandDefinition[],
): PublicTypes.SytuiKeymapInspection {
  const commandsById = new Map(commands.map((command) => [command.id, command]));
  const legend = Object.freeze(inspection.legend.map(toPublicLegendEntry));
  return Object.freeze({
    revision: inspection.revision,
    layers: Object.freeze(inspection.layers.map((layer) => toPublicLayer(layer, commandsById))),
    legend,
    palette: legend,
    diagnostics: Object.freeze(
      inspection.diagnostics.map((diagnostic) => Object.freeze({ ...diagnostic })),
    ),
    timeoutMs,
    transportTimeoutMs,
    timeoutProfile,
    truncated: inspection.truncated,
  });
}

function toPublicLayer(
  layer: CommandKeymapInspection["layers"][number],
  commandsById: ReadonlyMap<string, CommandDefinition>,
): PublicTypes.SytuiKeymapLayer {
  const commands = layer.commandIds.flatMap((commandId) => {
    const command = commandsById.get(commandId);
    return command === undefined ? [] : [toPublicCommand(command)];
  });
  return Object.freeze({
    id: layer.id,
    source: layer.source,
    precedence: layer.precedence,
    active: layer.active,
    commandIds: Object.freeze([...layer.commandIds]),
    commands: Object.freeze(commands),
    bindings: Object.freeze(layer.bindings.map(toPublicBinding)),
  });
}

function toPublicBinding(
  binding: CommandKeymapInspection["layers"][number]["bindings"][number],
): PublicTypes.SytuiKeymapBinding {
  return Object.freeze({
    commandId: binding.commandId,
    source: binding.source,
    layer: binding.layer,
    signature: binding.signature,
    sequence: Object.freeze(binding.sequence.map(copyKeyStroke)),
    disabled: binding.disabled,
  });
}

function toPublicLegendEntry(
  entry: CommandKeymapInspection["legend"][number],
): PublicTypes.SytuiKeymapLegendEntry {
  return Object.freeze({
    commandId: entry.commandId,
    label: entry.label,
    source: entry.source,
    layer: entry.layer,
    targetId: entry.targetId,
    disabled: entry.disabled,
    routes: Object.freeze(
      entry.routes.map((route) =>
        Object.freeze({
          signature: route.signature,
          display: route.display,
          sequence: Object.freeze(route.sequence.map(copyKeyStroke)),
          multiStroke: route.multiStroke,
        }),
      ),
    ),
    ...(entry.active === undefined ? {} : { active: entry.active }),
  });
}

function toPublicCommand(definition: CommandDefinition): PublicTypes.SytuiCommandDefinition {
  const contextPredicate = definition.contextPredicate;
  return Object.freeze({
    id: definition.id,
    ...(definition.actionId === undefined ? {} : { actionId: definition.actionId }),
    title: definition.title,
    source: definition.source,
    ...(definition.layer === undefined ? {} : { layer: definition.layer }),
    ...(definition.focusScopeId === undefined ? {} : { focusScopeId: definition.focusScopeId }),
    ...(definition.targetId === undefined ? {} : { targetId: definition.targetId }),
    ...(definition.contextDomain === undefined ? {} : { contextDomain: definition.contextDomain }),
    ...(contextPredicate === undefined
      ? {}
      : {
          contextPredicate: (context: PublicTypes.SytuiCommandContext): boolean =>
            contextPredicate(toCoreContext(context)),
        }),
    ...(definition.argumentSchema === undefined
      ? {}
      : { argumentSchema: definition.argumentSchema }),
    ...(definition.keyboardRoutes === undefined
      ? {}
      : {
          keyboardRoutes: Object.freeze(
            definition.keyboardRoutes.map((route) =>
              Object.freeze({
                ...(route.keys === undefined
                  ? {}
                  : { keys: Object.freeze(route.keys.map(copyKeyStroke)) }),
                ...(route.sequence === undefined
                  ? {}
                  : { sequence: Object.freeze(route.sequence.map(copyKeyStroke)) }),
              }),
            ),
          ),
        }),
    ...(definition.pointerRoutes === undefined
      ? {}
      : {
          pointerRoutes: Object.freeze(
            definition.pointerRoutes.map((route) => Object.freeze({ ...route })),
          ),
        }),
    ...(definition.disabled === undefined ? {} : { disabled: definition.disabled }),
  });
}

function copyKeyStroke(
  stroke: PublicTypes.SytuiKeyStroke | CoreKeyStroke,
): PublicTypes.SytuiKeyStroke {
  const modifiers = stroke.modifiers?.filter(isPublicKeyModifier);
  return Object.freeze({
    key: stroke.key,
    ...(modifiers === undefined ? {} : { modifiers: Object.freeze(modifiers) }),
  });
}

type PublicKeyModifier = NonNullable<PublicTypes.SytuiKeyStroke["modifiers"]>[number];

function isPublicKeyModifier(value: string): value is PublicKeyModifier {
  return (
    value === "alt" ||
    value === "control" ||
    value === "meta" ||
    value === "shift" ||
    value === "super"
  );
}

function isPublicKeyStroke(value: unknown): value is KeyStrokeInputs[number] {
  if (value === null || typeof value !== "object" || !("key" in value)) return false;
  if (typeof value.key !== "string") return false;
  if (!("modifiers" in value) || value.modifiers === undefined) return true;
  return (
    Array.isArray(value.modifiers) &&
    value.modifiers.every((name) => name === "ctrl" || name === "mod" || isPublicKeyModifier(name))
  );
}

function isKeymapCommandArray(
  value: PublicTypes.SytuiKeymapInput,
): value is readonly PublicTypes.SytuiKeymapCommandSpec[] {
  return Array.isArray(value);
}

function isKeyStrokeArray(value: unknown): value is KeyStrokeInputs {
  return Array.isArray(value);
}

type KeyStrokeInputs = Exclude<PublicTypes.SytuiKeySequenceInput, string>;

function toCoreKeyStroke(stroke: KeyStrokeInputs[number]): CoreKeyStroke {
  return Object.freeze({
    key: stroke.key,
    ...(stroke.modifiers === undefined
      ? {}
      : {
          modifiers: Object.freeze(
            // An unknown name passes through for the core to refuse.
            stroke.modifiers.map((name) => (normalizeModifierAlias(name) ?? name) as KeyModifier),
          ),
        }),
  });
}

function normalizedTimeout(value: number | undefined): number {
  if (value === undefined || !Number.isFinite(value)) return DEFAULT_KEYMAP_TIMEOUT_MS;
  return Math.min(MAX_KEYMAP_TIMEOUT_MS, Math.max(0, Math.floor(value)));
}

function normalizedTransportTimeout(value: number | undefined): number {
  // The native parser rejects zero, while the application router permits it.
  return Math.max(1, normalizedTimeout(value));
}

function adaptResult<Input, Output>(
  result:
    | { readonly ok: true; readonly value: Input }
    | { readonly ok: false; readonly error: CoreError },
  map: (value: Input) => Output,
): PublicResult<Output> {
  if (!result.ok) return failureFromCore(result.error);
  return Object.freeze({ ok: true as const, value: map(result.value) });
}

interface CoreError {
  readonly code: string;
  readonly operation: string;
  readonly expected: readonly string[];
  readonly received: readonly string[];
  readonly remedy: string;
}

function failureFromCore(error: CoreError): PublicResult<never> {
  return Object.freeze({
    ok: false as const,
    error: Object.freeze({
      code: error.code,
      operation: error.operation,
      expected: Object.freeze([...error.expected]),
      received: Object.freeze([...error.received]),
      remedy: error.remedy,
      severity: "error" as const,
      redacted: true as const,
    }),
  });
}

function publicFailure(code: string, operation: string, cause: unknown): PublicResult<never> {
  return Object.freeze({
    ok: false as const,
    error: Object.freeze({
      code,
      operation,
      expected: Object.freeze(["a bounded keymap value"]),
      received: Object.freeze([cause instanceof Error ? "an Error value" : "an invalid value"]),
      remedy: "repair the keymap input and retry",
      severity: "error" as const,
      redacted: true as const,
    }),
  });
}
