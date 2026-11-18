import {
  MAX_INTERACTION_BINDINGS,
  type CommandDefinition,
} from "../../../src/core/interaction-shared.ts";
import { type KeymapCommandSpec } from "../../../src/core/interaction-keymap-authoring.ts";

/** Semantic reasons that justify intentionally omitting a pointer route. */
export const KEYBOARD_ONLY_SEMANTIC_CASES = Object.freeze([
  "navigation",
  "text-editing",
  "keyboard-chord",
] as const);

export type KeyboardOnlySemanticCase = (typeof KEYBOARD_ONLY_SEMANTIC_CASES)[number];

export interface KeyboardOnlyDecision {
  readonly commandId: string;
  readonly semanticCase: KeyboardOnlySemanticCase;
}

export interface KeyboardPointerParityOptions {
  /** Explicit decisions for application commands with no pointer route. */
  readonly keyboardOnly?: readonly KeyboardOnlyDecision[];
}

export interface KeyboardPointerParityViolation {
  readonly commandId: string;
  readonly title: string;
  readonly diagnostic: string;
  readonly remedy: string;
}

export interface KeyboardPointerParityReport {
  readonly checked: number;
  readonly pointerRouted: readonly string[];
  readonly keyboardOnly: readonly KeyboardOnlyDecision[];
}

export type KeyboardPointerParityErrorCode =
  | "SYTUI_POINTER_PARITY_INVALID_INPUT"
  | "SYTUI_POINTER_PARITY_INVALID_DECISION"
  | "SYTUI_POINTER_PARITY_MISSING_DECISION";

export interface KeyboardPointerParityError {
  readonly code: KeyboardPointerParityErrorCode;
  readonly operation: "testing.keyboardPointerParity";
  readonly expected: readonly string[];
  readonly received: readonly string[];
  readonly remedy: string;
  readonly diagnostic: string;
  readonly violations: readonly KeyboardPointerParityViolation[];
  readonly severity: "error";
  readonly redacted: true;
}

export type KeyboardPointerParityResult =
  | Readonly<{ readonly ok: true; readonly value: KeyboardPointerParityReport }>
  | Readonly<{ readonly ok: false; readonly error: KeyboardPointerParityError }>;

type KeyboardPointerParityCommand = CommandDefinition | KeymapCommandSpec;

/**
 * Require every app-authored keyboard command to make its pointer decision
 * explicit. This rule reports; it never invents a pointer route.
 */
export function checkKeyboardPointerParity(
  input:
    | readonly KeyboardPointerParityCommand[]
    | Readonly<{ readonly commands: readonly KeyboardPointerParityCommand[] }>
    | Readonly<{ readonly bindings: readonly KeyboardPointerParityCommand[] }>,
  options: KeyboardPointerParityOptions = {},
): KeyboardPointerParityResult {
  const commands = commandList(input);
  if (commands === null) {
    return failure(
      "SYTUI_POINTER_PARITY_INVALID_INPUT",
      ["an array of command definitions or a compiled keymap"],
      [typeof input],
      "pass renderer.output.interaction, a compiled keymap, or its commands array",
      "pointer parity input is not a command collection",
      [],
    );
  }

  const pointerRouteError = validatePointerRoutes(commands);
  if (pointerRouteError !== null) return pointerRouteError;

  const decisions = options.keyboardOnly ?? [];
  const byId = new Map<string, KeyboardOnlyDecision>();
  for (const decision of decisions) {
    if (!isKeyboardOnlyDecision(decision)) {
      return failure(
        "SYTUI_POINTER_PARITY_INVALID_DECISION",
        ["keyboardOnly decisions with a commandId and allowlisted semanticCase"],
        [describe(decision)],
        "use a command ID and one of KEYBOARD_ONLY_SEMANTIC_CASES",
        "keyboard-only decision is malformed or uses a non-allowlisted semantic case",
        [],
      );
    }
    if (byId.has(decision.commandId)) {
      return failure(
        "SYTUI_POINTER_PARITY_INVALID_DECISION",
        ["one keyboardOnly decision per command"],
        [decision.commandId],
        "remove the duplicate keyboard-only decision",
        `keyboard-only decision is duplicated for ${decision.commandId}`,
        [],
      );
    }
    byId.set(decision.commandId, decision);
  }

  const unknownDecisions = decisions.filter(
    (decision) =>
      !commands.some(
        (command) =>
          command.source === "application" &&
          keyboardRouteCount(command) > 0 &&
          command.id === decision.commandId,
      ),
  );
  if (unknownDecisions.length > 0) {
    return failure(
      "SYTUI_POINTER_PARITY_INVALID_DECISION",
      ["keyboardOnly decisions for app-authored commands"],
      unknownDecisions.map((decision) => decision.commandId),
      "declare only application commands that have keyboard routes",
      `keyboard-only decision targets an unknown or non-application command: ${unknownDecisions
        .map((decision) => decision.commandId)
        .join(", ")}`,
      [],
    );
  }

  const pointerRouted: string[] = [];
  const keyboardOnly: KeyboardOnlyDecision[] = [];
  const violations: KeyboardPointerParityViolation[] = [];
  let checked = 0;
  for (const command of commands) {
    if (command.source !== "application" || keyboardRouteCount(command) === 0) continue;
    checked += 1;
    if ((command.pointerRoutes?.length ?? 0) > 0) {
      pointerRouted.push(command.id);
      continue;
    }
    const decision = byId.get(command.id);
    if (decision !== undefined) {
      keyboardOnly.push(decision);
      continue;
    }
    const remedy = `Add pointerRoutes to ${command.id} or declare { commandId: "${command.id}", semanticCase: "navigation" } in keyboardOnly.`;
    violations.push(
      Object.freeze({
        commandId: command.id,
        title: command.title,
        diagnostic: `Application keyboard command ${command.id} has no pointer route or intentional keyboard-only decision.`,
        remedy,
      }),
    );
  }

  if (violations.length > 0) {
    return failure(
      "SYTUI_POINTER_PARITY_MISSING_DECISION",
      ["pointerRoutes or an intentional keyboard-only decision for every app keyboard command"],
      violations.map((violation) => violation.commandId),
      violations.map((violation) => violation.remedy).join(" "),
      violations.map((violation) => violation.diagnostic).join(" "),
      violations,
    );
  }

  return Object.freeze({
    ok: true as const,
    value: Object.freeze({
      checked,
      pointerRouted: Object.freeze(pointerRouted),
      keyboardOnly: Object.freeze(keyboardOnly),
    }),
  });
}

function commandList(
  input:
    | readonly KeyboardPointerParityCommand[]
    | Readonly<{ readonly commands: readonly KeyboardPointerParityCommand[] }>
    | Readonly<{ readonly bindings: readonly KeyboardPointerParityCommand[] }>,
): readonly KeyboardPointerParityCommand[] | null {
  if (isCommandArray(input)) return input;
  if (input === null || typeof input !== "object") return null;
  if ("commands" in input && isCommandArray(input.commands)) return input.commands;
  if ("bindings" in input && isCommandArray(input.bindings)) return input.bindings;
  return null;
}

function isCommandArray(value: unknown): value is readonly KeyboardPointerParityCommand[] {
  return Array.isArray(value);
}

function keyboardRouteCount(command: KeyboardPointerParityCommand): number {
  if ("keyboardRoutes" in command) return command.keyboardRoutes?.length ?? 0;
  if (!("keys" in command)) return 0;
  const keys: unknown = command.keys;
  return typeof keys === "string" ? 1 : Array.isArray(keys) ? keys.length : 0;
}

function validatePointerRoutes(
  commands: readonly KeyboardPointerParityCommand[],
): KeyboardPointerParityResult | null {
  for (const command of commands) {
    const routes: unknown = command.pointerRoutes;
    if (routes === undefined) continue;
    if (!Array.isArray(routes) || routes.length > MAX_INTERACTION_BINDINGS) {
      return failure(
        "SYTUI_POINTER_PARITY_INVALID_INPUT",
        ["bounded pointerRoutes arrays"],
        [command.id],
        `remove malformed pointer routes from ${command.id}`,
        `pointerRoutes for ${command.id} must be a bounded array`,
        [
          Object.freeze({
            commandId: command.id,
            title: command.title,
            diagnostic: `Pointer routes for ${command.id} are not a bounded array.`,
            remedy: `Use pointerRoutes with valid route records on ${command.id}.`,
          }),
        ],
      );
    }
    for (const [index, route] of routes.entries()) {
      if (isPointerRoute(route)) continue;
      return failure(
        "SYTUI_POINTER_PARITY_INVALID_INPUT",
        ["pointer route records with gesture activate/context/drag/scroll and a valid button"],
        [`${command.id}[${index}]`],
        `repair pointerRoutes[${index}] on ${command.id} before checking parity`,
        `pointerRoutes[${index}] on ${command.id} is malformed`,
        [
          Object.freeze({
            commandId: command.id,
            title: command.title,
            diagnostic: `Pointer route ${command.id}[${index}] is malformed.`,
            remedy: `Use { gesture: "activate", button: "primary" } or another valid pointer route on ${command.id}.`,
          }),
        ],
      );
    }
  }
  return null;
}

function isPointerRoute(value: unknown): boolean {
  if (value === null || typeof value !== "object" || !("gesture" in value)) return false;
  if (
    value.gesture !== "activate" &&
    value.gesture !== "context" &&
    value.gesture !== "drag" &&
    value.gesture !== "scroll"
  ) {
    return false;
  }
  if (!("button" in value) || value.button === undefined) return true;
  return (
    value.button === null ||
    value.button === "auxiliary" ||
    value.button === "primary" ||
    value.button === "secondary"
  );
}

function isKeyboardOnlyDecision(value: unknown): value is KeyboardOnlyDecision {
  if (value === null || typeof value !== "object") return false;
  if (!("commandId" in value) || typeof value.commandId !== "string") return false;
  return "semanticCase" in value && isKeyboardOnlySemanticCase(value.semanticCase);
}

function isKeyboardOnlySemanticCase(value: unknown): value is KeyboardOnlySemanticCase {
  return (
    typeof value === "string" &&
    KEYBOARD_ONLY_SEMANTIC_CASES.some((semanticCase) => semanticCase === value)
  );
}

function failure(
  code: KeyboardPointerParityErrorCode,
  expected: readonly string[],
  received: readonly string[],
  remedy: string,
  diagnostic: string,
  violations: readonly KeyboardPointerParityViolation[],
): KeyboardPointerParityResult {
  return Object.freeze({
    ok: false as const,
    error: Object.freeze({
      code,
      operation: "testing.keyboardPointerParity" as const,
      expected: Object.freeze([...expected]),
      received: Object.freeze([...received]),
      remedy,
      diagnostic,
      violations: Object.freeze([...violations]),
      severity: "error" as const,
      redacted: true as const,
    }),
  });
}

function describe(value: unknown): string {
  if (value === null) return "null";
  if (typeof value !== "object") return typeof value;
  return "object";
}
