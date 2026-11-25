import {
  actionIdValue,
  errorRecord,
  type CommandArgumentField,
  type CommandArgumentValue,
  type CommandArgumentSchema,
  type CommandDefinition,
  type CommandInput,
  type CommandInvocation,
  type InteractionResult,
  type KeyBinding,
  type KeyStroke,
  type PointerBinding,
  type PointerEventMetadata,
  type StoredCommand,
} from "./interaction-shared.ts";
import { matchedKeyboardInput } from "./interaction-commands-normalization.ts";
import { success, failure } from "../runtime/result.ts";
import { isUnknownArray } from "../runtime/guards.ts";
import { compareOrdinal } from "../runtime/text.ts";

export interface CommandLegendEntry {
  readonly commandId: string;
  readonly label: string;
  readonly keys: readonly string[];
  readonly disabled: boolean;
}

function isCommandSource(value: unknown): value is CommandDefinition["source"] {
  return (
    value === "host-safety" ||
    value === "modal-scope" ||
    value === "explicit-user" ||
    value === "focused-component" ||
    value === "ancestor" ||
    value === "application" ||
    value === "library"
  );
}

function hasValidCommandHeader(definition: CommandDefinition): boolean {
  return (
    typeof definition.id === "string" &&
    typeof definition.title === "string" &&
    isCommandSource(definition.source) &&
    (definition.actionId === undefined || typeof definition.actionId === "bigint") &&
    (definition.layer === undefined || typeof definition.layer === "string") &&
    (definition.focusScopeId === undefined ||
      definition.focusScopeId === null ||
      typeof definition.focusScopeId === "string") &&
    (definition.targetId === undefined ||
      definition.targetId === null ||
      typeof definition.targetId === "bigint") &&
    (definition.contextDomain === undefined || typeof definition.contextDomain === "string") &&
    (definition.contextPredicate === undefined ||
      typeof definition.contextPredicate === "function") &&
    (definition.disabled === undefined || typeof definition.disabled === "boolean")
  );
}

function invalidCommandSnapshot(): InteractionResult<CommandDefinition> {
  return failure(
    errorRecord(
      "interaction-command-invalid",
      "interaction.command.register",
      ["a command definition with valid routes and argument fields"],
      ["malformed command definition"],
      "provide valid command routes and argument fields",
    ),
  );
}

function captureArgumentSchema(
  value: CommandDefinition["argumentSchema"],
): CommandArgumentSchema | null | undefined {
  if (value === undefined) return undefined;
  const rawFields = value.fields;
  if (!isUnknownArray(rawFields)) return null;
  const fields: CommandArgumentField[] = [];
  for (const rawField of rawFields) {
    const { name, kind, required, enumValues } = rawField;
    if (
      typeof name !== "string" ||
      (kind !== "boolean" && kind !== "number" && kind !== "string") ||
      typeof required !== "boolean"
    ) {
      return null;
    }
    let capturedEnumValues: readonly string[] | undefined;
    if (enumValues !== undefined) {
      if (!isUnknownArray(enumValues)) return null;
      const values: string[] = [];
      for (const entry of enumValues) {
        if (typeof entry !== "string") return null;
        values.push(entry);
      }
      capturedEnumValues = Object.freeze(values);
    }
    fields.push(
      Object.freeze({
        name,
        kind,
        required,
        ...(capturedEnumValues === undefined ? {} : { enumValues: capturedEnumValues }),
      }),
    );
  }
  return Object.freeze({ fields: Object.freeze(fields) });
}

function captureKeyStrokes(value: readonly KeyStroke[]): readonly KeyStroke[] | null {
  const strokes: KeyStroke[] = [];
  for (const rawStroke of value) {
    const key = rawStroke.key;
    const rawModifiers = rawStroke.modifiers;
    if (typeof key !== "string") return null;
    if (rawModifiers !== undefined && !isUnknownArray(rawModifiers)) return null;
    strokes.push(
      Object.freeze({
        key,
        ...(rawModifiers === undefined ? {} : { modifiers: Object.freeze([...rawModifiers]) }),
      }),
    );
  }
  return Object.freeze(strokes);
}

function captureKeyboardRoutes(
  value: CommandDefinition["keyboardRoutes"],
): readonly KeyBinding[] | null | undefined {
  if (value === undefined) return undefined;
  const routes: KeyBinding[] = [];
  for (const rawRoute of value) {
    const rawKeys = rawRoute.keys;
    const rawSequence = rawRoute.sequence;
    const keys = rawKeys === undefined ? undefined : captureKeyStrokes(rawKeys);
    const sequence = rawSequence === undefined ? undefined : captureKeyStrokes(rawSequence);
    if (keys === null || sequence === null) return null;
    routes.push(
      Object.freeze({
        ...(keys === undefined ? {} : { keys }),
        ...(sequence === undefined ? {} : { sequence }),
      }),
    );
  }
  return Object.freeze(routes);
}

function capturePointerRoutes(
  value: CommandDefinition["pointerRoutes"],
): readonly PointerBinding[] | null | undefined {
  if (value === undefined) return undefined;
  const routes: PointerBinding[] = [];
  for (const rawRoute of value) {
    const gesture = rawRoute.gesture;
    const button = rawRoute.button;
    if (
      (gesture !== "activate" &&
        gesture !== "context" &&
        gesture !== "drag" &&
        gesture !== "scroll") ||
      (button !== undefined &&
        button !== null &&
        button !== "auxiliary" &&
        button !== "primary" &&
        button !== "secondary")
    ) {
      return null;
    }
    routes.push(Object.freeze({ gesture, ...(button === undefined ? {} : { button }) }));
  }
  return Object.freeze(routes);
}

export function captureCommandDefinition(
  input: CommandDefinition,
): InteractionResult<CommandDefinition> {
  try {
    const {
      id,
      actionId,
      title,
      source,
      layer,
      focusScopeId,
      targetId,
      contextDomain,
      contextPredicate,
      argumentSchema,
      keyboardRoutes,
      pointerRoutes,
      disabled,
    } = input;
    if (typeof id !== "string" || typeof title !== "string" || !isCommandSource(source)) {
      return invalidCommandSnapshot();
    }
    const header = {
      id,
      ...(actionId === undefined ? {} : { actionId }),
      title,
      source,
      ...(layer === undefined ? {} : { layer }),
      ...(focusScopeId === undefined ? {} : { focusScopeId }),
      ...(targetId === undefined ? {} : { targetId }),
      ...(contextDomain === undefined ? {} : { contextDomain }),
      ...(contextPredicate === undefined ? {} : { contextPredicate }),
      ...(disabled === undefined ? {} : { disabled }),
    } satisfies CommandDefinition;
    if (!hasValidCommandHeader(header)) return invalidCommandSnapshot();
    const capturedArgumentSchema = captureArgumentSchema(argumentSchema);
    if (capturedArgumentSchema === null) return invalidCommandSnapshot();
    const capturedKeyboardRoutes = captureKeyboardRoutes(keyboardRoutes);
    if (capturedKeyboardRoutes === null) return invalidCommandSnapshot();
    const capturedPointerRoutes = capturePointerRoutes(pointerRoutes);
    if (capturedPointerRoutes === null) return invalidCommandSnapshot();
    return success(
      Object.freeze({
        ...header,
        ...(capturedArgumentSchema === undefined ? {} : { argumentSchema: capturedArgumentSchema }),
        ...(capturedKeyboardRoutes === undefined ? {} : { keyboardRoutes: capturedKeyboardRoutes }),
        ...(capturedPointerRoutes === undefined ? {} : { pointerRoutes: capturedPointerRoutes }),
      }),
    );
  } catch {
    // A throwing accessor makes the command unserializable.
    return invalidCommandSnapshot();
  }
}

function freezeKeyStrokes(strokes: readonly KeyStroke[]): readonly KeyStroke[] {
  return Object.freeze(
    strokes.map((stroke) =>
      Object.freeze({
        ...stroke,
        ...(stroke.modifiers === undefined
          ? {}
          : { modifiers: Object.freeze([...stroke.modifiers]) }),
      }),
    ),
  );
}

function freezeKeyBinding(binding: KeyBinding): KeyBinding {
  return Object.freeze({
    ...binding,
    ...(binding.keys === undefined ? {} : { keys: freezeKeyStrokes(binding.keys) }),
    ...(binding.sequence === undefined ? {} : { sequence: freezeKeyStrokes(binding.sequence) }),
  });
}

export function snapshotCommandDefinition(definition: CommandDefinition): CommandDefinition {
  return Object.freeze({
    ...definition,
    ...(definition.argumentSchema === undefined
      ? {}
      : {
          argumentSchema: Object.freeze({
            fields: Object.freeze(
              definition.argumentSchema.fields.map((field) =>
                Object.freeze({
                  ...field,
                  ...(field.enumValues === undefined
                    ? {}
                    : { enumValues: Object.freeze([...field.enumValues]) }),
                }),
              ),
            ),
          }),
        }),
    ...(definition.keyboardRoutes === undefined
      ? {}
      : {
          keyboardRoutes: Object.freeze(definition.keyboardRoutes.map(freezeKeyBinding)),
        }),
    ...(definition.pointerRoutes === undefined
      ? {}
      : {
          pointerRoutes: Object.freeze(
            definition.pointerRoutes.map((binding) => Object.freeze({ ...binding })),
          ),
        }),
  });
}

export function freezeStoredCommand(
  definition: CommandDefinition,
  keyboard: string[],
  keyboardSequences: KeyStroke[][],
  pointer: string[],
): StoredCommand {
  return Object.freeze({
    definition,
    keyboard: Object.freeze(keyboard),
    keyboardSequences: Object.freeze(keyboardSequences.map((sequence) => Object.freeze(sequence))),
    pointer: Object.freeze(pointer),
  });
}

export function createCommandLegend(
  commands: readonly StoredCommand[],
): readonly CommandLegendEntry[] {
  const entries: CommandLegendEntry[] = [];
  for (const stored of commands) {
    if (stored.keyboard.length === 0) continue;
    entries.push(
      Object.freeze({
        commandId: stored.definition.id,
        label: stored.definition.title,
        keys: stored.keyboard,
        disabled: stored.definition.disabled === true,
      }),
    );
  }
  entries.sort((left, right) => compareOrdinal(left.commandId, right.commandId));
  return Object.freeze(entries);
}

export function serializeCommandInvocation(
  input: CommandInput,
  selected: StoredCommand,
  argumentsValue: Readonly<Record<string, CommandArgumentValue>>,
  pointer: PointerEventMetadata | undefined,
): InteractionResult<CommandInvocation> {
  const inputRoute: CommandInvocation["inputRoute"] =
    input.kind === "keyboard" ? "keyboard" : input.kind === "pointer" ? "pointer" : "programmatic";
  const base: Pick<
    CommandInvocation,
    "commandId" | "actionId" | "inputRoute" | "targetId" | "arguments"
  > = {
    commandId: selected.definition.id,
    actionId: actionIdValue(selected.definition.actionId),
    inputRoute,
    targetId: input.targetId ?? selected.definition.targetId ?? null,
    arguments: argumentsValue,
  };
  if (input.kind === "keyboard") {
    const matched = matchedKeyboardInput(input.sequence);
    if (!matched.ok) return matched;
    return success(Object.freeze({ ...base, ...matched.value }));
  }
  if (input.kind === "pointer") {
    return success(
      Object.freeze({
        ...base,
        button: input.button ?? null,
        gesture: input.gesture,
        ...(pointer === undefined
          ? {}
          : {
              modifiers: pointer.modifiers,
              pointer,
            }),
      }),
    );
  }
  return success(Object.freeze(base));
}
