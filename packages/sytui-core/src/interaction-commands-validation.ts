import {
  describeUnknown,
  errorRecord,
  failure,
  sourceRank,
  success,
  validIdentifier,
  type CommandContext,
  type CommandDefinition,
  type InteractionResult,
  type StoredCommand,
} from "./interaction-shared.ts";

export function normalizeLimit(value: number | undefined, maximum: number): number {
  if (value === undefined || !Number.isFinite(value)) return maximum;
  return Math.min(maximum, Math.max(1, Math.floor(value)));
}

export function commandIncluded(
  stored: StoredCommand,
  eligibleCommandIds: ReadonlySet<string> | undefined,
): boolean {
  return eligibleCommandIds === undefined || eligibleCommandIds.has(stored.definition.id);
}

export function compareStoredCommandPriority(left: StoredCommand, right: StoredCommand): number {
  const rank = sourceRank(right.definition.source) - sourceRank(left.definition.source);
  return rank === 0 ? compareStableText(left.definition.id, right.definition.id) : rank;
}

export function keyboardRouteMatches(
  routes: readonly string[],
  signatures: readonly string[],
  allowPrefixes: boolean,
): boolean {
  if (signatures.length === 0) return true;
  for (const route of routes) {
    for (const signature of signatures) {
      if (route === signature || (allowPrefixes && route.startsWith(`${signature}>`))) {
        return true;
      }
    }
  }
  return false;
}

export function invalidCommandDefinition(
  definition: CommandDefinition,
): ReturnType<typeof errorRecord> | null {
  if (
    validIdentifier(definition.id) &&
    definition.title.length > 0 &&
    definition.title.length <= 256 &&
    (definition.contextDomain === undefined || validIdentifier(definition.contextDomain)) &&
    (definition.layer === undefined || validIdentifier(definition.layer)) &&
    (definition.focusScopeId === undefined ||
      definition.focusScopeId === null ||
      validIdentifier(definition.focusScopeId))
  ) {
    return null;
  }
  return errorRecord(
    "interaction-command-invalid",
    "interaction.command.register",
    ["valid command, layer, and focus-scope identifiers with a non-empty title"],
    [definition.id, definition.layer ?? "default", definition.focusScopeId ?? "none"],
    "use bounded identifiers and a non-empty title",
  );
}

export function allowedInCommandContext(
  definition: CommandDefinition,
  context: CommandContext,
): boolean {
  return allowedInModal(definition, context) && allowedInFocusScope(definition, context);
}

function allowedInFocusScope(definition: CommandDefinition, context: CommandContext): boolean {
  if (definition.focusScopeId === undefined) return true;
  const activeScope = context.focusScopeId ?? context.modalScopeId;
  return activeScope === definition.focusScopeId;
}

function allowedInModal(definition: CommandDefinition, context: CommandContext): boolean {
  if (context.modalScopeId === null) return true;
  if (definition.source === "host-safety" || definition.source === "modal-scope") return true;
  if (
    context.inputRoute === "pointer" &&
    definition.targetId !== undefined &&
    definition.targetId !== null
  ) {
    return true;
  }
  return (
    definition.targetId !== undefined &&
    definition.targetId !== null &&
    definition.targetId === context.focusedNodeId
  );
}

export function shorterPrefix(left: string, right: string): string | null {
  if (right.startsWith(`${left}>`)) return left;
  if (left.startsWith(`${right}>`)) return right;
  return null;
}

export function compareStableText(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

export function validateContextPredicate(
  definition: CommandDefinition,
  context: CommandContext,
): InteractionResult<boolean> {
  if (definition.contextPredicate === undefined) return success(true);
  try {
    return success(definition.contextPredicate(context));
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
}
