import {
  actionIdValue,
  success,
  type CommandArgumentValue,
  type CommandDefinition,
  type CommandInput,
  type CommandInvocation,
  type InteractionResult,
  type KeyBinding,
  type KeyStroke,
  type PointerEventMetadata,
  type StoredCommand,
} from "./interaction-shared.ts";
import { matchedKeyboardInput } from "./interaction-commands-normalization.ts";

export interface CommandLegendEntry {
  readonly commandId: string;
  readonly label: string;
  readonly keys: readonly string[];
  readonly disabled: boolean;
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
    definition: snapshotCommandDefinition(definition),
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
  entries.sort((left, right) => left.commandId.localeCompare(right.commandId));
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
