import {
  compileKeymap,
  normalizeKeyStroke,
  type CommandDefinition,
  type InteractionError,
} from "@sytui/core";
import type { InputInteractionArtifactSnapshot } from "@sytui/host-node";

import type {
  ComponentTestCompiledKeymap,
  ComponentTestKeymapCompileOptions,
  ComponentTestKeymapInput,
} from "./component-renderer-types.ts";
import { ComponentTestRendererException, inputError } from "./component-renderer-errors.ts";

type KeymapResolution =
  | Readonly<{
      readonly ok: true;
      readonly value: ComponentTestCompiledKeymap | null;
      readonly timeoutMs?: number;
    }>
  | Readonly<{ readonly ok: false; readonly error: InteractionError }>;

export function resolveComponentTestKeymap(
  input: ComponentTestKeymapInput | undefined,
  options: ComponentTestKeymapCompileOptions | undefined,
): KeymapResolution {
  if (input === undefined) return Object.freeze({ ok: true as const, value: null });
  if (isCompiledKeymap(input)) {
    return Object.freeze({
      ok: true as const,
      value: input,
      ...(input.timeoutMs === undefined
        ? options?.timeoutMs === undefined
          ? {}
          : { timeoutMs: options.timeoutMs }
        : { timeoutMs: input.timeoutMs }),
    });
  }
  const compiled = compileKeymap(input, options);
  return compiled.ok
    ? Object.freeze({
        ok: true as const,
        value: compiled.value,
        ...(options?.timeoutMs === undefined ? {} : { timeoutMs: options.timeoutMs }),
      })
    : Object.freeze({ ok: false as const, error: compiled.error });
}

export function checkedComponentTestKeymap(
  input: ComponentTestKeymapInput | undefined,
  options: ComponentTestKeymapCompileOptions | undefined,
): Readonly<{
  readonly keymap: ComponentTestCompiledKeymap | null;
  readonly timeoutMs?: number;
}> {
  const keymap = resolveComponentTestKeymap(input, options);
  if (keymap.ok) {
    return Object.freeze({
      keymap: keymap.value,
      ...(keymap.timeoutMs === undefined ? {} : { timeoutMs: keymap.timeoutMs }),
    });
  }
  throw new ComponentTestRendererException(
    inputError(
      "render.keymap",
      ["a bounded authored keymap"],
      [keymap.error.code],
      "repair the authored keymap before retrying",
    ),
  );
}

/** Merge authored routes exactly as the public facade merges them at publication. */
export function mergeComponentTestKeymap(
  artifacts: InputInteractionArtifactSnapshot,
  keymap: ComponentTestCompiledKeymap | null,
): InputInteractionArtifactSnapshot {
  if (keymap === null || keymap.commands.length === 0) return artifacts;

  const semanticBindings = artifacts.bindings.map((binding, index) => ({
    binding,
    index,
    semanticCommandId:
      artifacts.commandTargets?.find((target) => target.commandId === binding.id)
        ?.semanticCommandId ?? binding.contextDomain,
  }));
  const bindings = [...artifacts.bindings];
  const keymapOnly: CommandDefinition[] = [];

  for (const command of keymap.commands) {
    const matches = semanticBindings.filter(
      (candidate) =>
        candidate.binding.id === command.id || candidate.semanticCommandId === command.id,
    );
    if (matches.length === 0) {
      keymapOnly.push(command);
      continue;
    }

    let merged = false;
    let incompatible = false;
    for (const match of matches) {
      const scene = bindings[match.index];
      if (scene === undefined) continue;
      if (!compatibleCommandIdentity(scene, command)) {
        incompatible = true;
        continue;
      }
      bindings[match.index] = mergeCommandDefinitions(scene, command);
      merged = true;
    }
    if (!merged || incompatible) keymapOnly.push(command);
  }

  return Object.freeze({
    ...artifacts,
    bindings: Object.freeze([...bindings, ...keymapOnly]),
  });
}

function isCompiledKeymap(value: ComponentTestKeymapInput): value is ComponentTestCompiledKeymap {
  return (
    !Array.isArray(value) &&
    typeof value === "object" &&
    value !== null &&
    "commands" in value &&
    "inspection" in value &&
    typeof value.inspect === "function"
  );
}

function compatibleCommandIdentity(scene: CommandDefinition, keymap: CommandDefinition): boolean {
  return (
    (keymap.actionId === undefined ||
      scene.actionId === undefined ||
      keymap.actionId === scene.actionId) &&
    (keymap.targetId === undefined ||
      scene.targetId === undefined ||
      keymap.targetId === scene.targetId) &&
    (keymap.contextDomain === undefined ||
      scene.contextDomain === undefined ||
      keymap.contextDomain === scene.contextDomain) &&
    (keymap.focusScopeId === undefined || keymap.focusScopeId === scene.focusScopeId) &&
    (keymap.argumentSchema === undefined ||
      (scene.argumentSchema !== undefined &&
        commandArgumentSchemasEqual(scene.argumentSchema, keymap.argumentSchema))) &&
    (keymap.contextPredicate === undefined ||
      (scene.contextPredicate !== undefined &&
        keymap.contextPredicate === scene.contextPredicate)) &&
    (keymap.disabled !== true || scene.disabled === true)
  );
}

function mergeCommandDefinitions(
  scene: CommandDefinition,
  keymap: CommandDefinition,
): CommandDefinition {
  const keyboardRoutes = mergeKeyboardRoutes(scene.keyboardRoutes, keymap.keyboardRoutes);
  const pointerRoutes = mergePointerRoutes(scene.pointerRoutes, keymap.pointerRoutes);
  return Object.freeze({
    ...scene,
    ...(scene.actionId === undefined && keymap.actionId !== undefined
      ? { actionId: keymap.actionId }
      : {}),
    ...(scene.argumentSchema === undefined && keymap.argumentSchema !== undefined
      ? { argumentSchema: keymap.argumentSchema }
      : {}),
    ...(scene.contextDomain === undefined && keymap.contextDomain !== undefined
      ? { contextDomain: keymap.contextDomain }
      : {}),
    ...(scene.contextPredicate === undefined && keymap.contextPredicate !== undefined
      ? { contextPredicate: keymap.contextPredicate }
      : {}),
    ...(scene.disabled === undefined && keymap.disabled !== undefined
      ? { disabled: keymap.disabled }
      : {}),
    ...(scene.focusScopeId === undefined && keymap.focusScopeId !== undefined
      ? { focusScopeId: keymap.focusScopeId }
      : {}),
    ...(scene.layer === undefined && keymap.layer !== undefined ? { layer: keymap.layer } : {}),
    ...(scene.targetId === undefined && keymap.targetId !== undefined
      ? { targetId: keymap.targetId }
      : {}),
    ...(keyboardRoutes === undefined ? {} : { keyboardRoutes }),
    ...(pointerRoutes === undefined ? {} : { pointerRoutes }),
  });
}

function mergeKeyboardRoutes(
  scene: CommandDefinition["keyboardRoutes"],
  keymap: CommandDefinition["keyboardRoutes"],
): CommandDefinition["keyboardRoutes"] {
  if (scene === undefined && keymap === undefined) return undefined;
  const routes = [...(scene ?? []), ...(keymap ?? [])];
  const seen = new Set<string>();
  return Object.freeze(
    routes.filter((route) => {
      const signature = keyboardRouteSignature(route);
      if (seen.has(signature)) return false;
      seen.add(signature);
      return true;
    }),
  );
}

function mergePointerRoutes(
  scene: CommandDefinition["pointerRoutes"],
  keymap: CommandDefinition["pointerRoutes"],
): CommandDefinition["pointerRoutes"] {
  if (scene === undefined && keymap === undefined) return undefined;
  const routes = [...(scene ?? []), ...(keymap ?? [])];
  const seen = new Set<string>();
  return Object.freeze(
    routes.filter((route) => {
      const signature = `${route.gesture}:${route.button ?? "all"}`;
      if (seen.has(signature)) return false;
      seen.add(signature);
      return true;
    }),
  );
}

function keyboardRouteSignature(
  route: NonNullable<CommandDefinition["keyboardRoutes"]>[number],
): string {
  const sequence = route.sequence ?? route.keys ?? [];
  return sequence
    .map((stroke) => {
      const normalized = normalizeKeyStroke(stroke);
      if (!normalized.ok) return `${stroke.modifiers?.join("+") ?? ""}:${stroke.key}`;
      const modifiers = normalized.value.modifiers ?? [];
      return `${modifiers.join("+")}${modifiers.length > 0 ? "+" : ""}${normalized.value.key}`;
    })
    .join(">");
}

function commandArgumentSchemasEqual(
  left: NonNullable<CommandDefinition["argumentSchema"]>,
  right: NonNullable<CommandDefinition["argumentSchema"]>,
): boolean {
  if (left.fields.length !== right.fields.length) return false;
  return left.fields.every((field, index) => {
    const other = right.fields[index];
    if (
      other === undefined ||
      field.name !== other.name ||
      field.kind !== other.kind ||
      field.required !== other.required
    ) {
      return false;
    }
    if (field.enumValues === undefined || other.enumValues === undefined) {
      return field.enumValues === other.enumValues;
    }
    return (
      field.enumValues.length === other.enumValues.length &&
      field.enumValues.every((value, enumIndex) => value === other.enumValues?.[enumIndex])
    );
  });
}
