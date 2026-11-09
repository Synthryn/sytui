import {
  DEFAULT_TERMINAL_DIMENSIONS,
  loadNativeTextWrap,
  type InputInteractionArtifactSnapshot,
} from "@sytui/host-node";
import { normalizeKeyStroke } from "@sytui/core";
import { resolveViewportTree } from "@sytui/jsx/_internal/semantic-projection";
import type * as PublicTypes from "./public-types.ts";
import { synchronizeBoundInputFocus, validateInputBindings } from "./input-binding.ts";
import type { SytuiInputAttachmentManager } from "./input-attachment.ts";
import type { SytuiRenderRoot } from "./facade-types.ts";
import type { SytuiMeasuredScrollLookup } from "./public-types-source.ts";
import { bindLayoutMeasure, type LayoutMeasure } from "./layout-measure.ts";

export function createApplicationRenderRoot(
  canonicalRenderRoot: SytuiRenderRoot,
  inputAttachmentManager: SytuiInputAttachmentManager,
  configuredKeymap: PublicTypes.SytuiCompiledKeymap | null,
  focusedNodeId: () => bigint | null,
  _previousArtifacts: () => InputInteractionArtifactSnapshot | null,
  recordArtifacts: (artifacts: InputInteractionArtifactSnapshot | null) => void,
  measuredScrollFor?: (viewport: PublicTypes.UIViewport | null) => SytuiMeasuredScrollLookup,
  measureLayout?: LayoutMeasure,
  additionalBindings?: SytuiInputAttachmentManager["bindings"],
): SytuiRenderRoot {
  let textWrap: ReturnType<typeof loadNativeTextWrap>;
  let textWrapLoaded = false;
  return (root, context) => {
    if (!textWrapLoaded) {
      textWrap = loadNativeTextWrap();
      textWrapLoaded = true;
    }
    const viewport = context.interaction.viewport ?? DEFAULT_TERMINAL_DIMENSIONS;
    const liveRoot = resolveViewportTree(root, {
      viewport,
      ...(textWrap === undefined ? {} : { textWrap }),
      ...(measureLayout === undefined
        ? {}
        : { measureLayout: bindLayoutMeasure(measureLayout, viewport) }),
    });
    const attachedRoot = inputAttachmentManager.discover(liveRoot);
    const renderContext =
      measuredScrollFor === undefined
        ? context
        : Object.freeze({
            ...context,
            measuredScrollFor: measuredScrollFor(context.interaction.viewport),
          });
    const renderedOutput = canonicalRenderRoot(attachedRoot, renderContext);
    let artifacts: InputInteractionArtifactSnapshot | null;
    let inputBindings: ReturnType<SytuiInputAttachmentManager["bindings"]>;
    try {
      artifacts = mergeApplicationKeymap(renderedOutput.artifacts ?? null, configuredKeymap);
      inputBindings = [...inputAttachmentManager.bindings(), ...(additionalBindings?.() ?? [])];
      validateInputBindings(inputBindings, artifacts);
    } catch (cause: unknown) {
      try {
        renderedOutput.onAbort?.();
      } catch (cleanup: unknown) {
        throw new AggregateError([cause, cleanup], "render root preparation failed", {
          cause: cleanup,
        });
      }
      throw cause;
    }
    return Object.freeze({
      ...renderedOutput,
      ...(artifacts === null ? {} : { artifacts }),
      onCommit: (): void => {
        recordArtifacts(artifacts);
        if (artifacts !== null && inputBindings.length > 0) {
          synchronizeBoundInputFocus(inputBindings, artifacts, focusedNodeId());
        }
        renderedOutput.onCommit?.();
      },
    });
  };
}

function mergeApplicationKeymap(
  artifacts: InputInteractionArtifactSnapshot | null,
  keymap: PublicTypes.SytuiCompiledKeymap | null,
): InputInteractionArtifactSnapshot | null {
  if (artifacts === null || keymap === null || keymap.commands.length === 0) return artifacts;

  const semanticBindings = artifacts.bindings.map((binding, index) => ({
    binding,
    index,
    semanticCommandId:
      artifacts.commandTargets?.find((target) => target.commandId === binding.id)
        ?.semanticCommandId ?? binding.contextDomain,
  }));
  const bindings = [...artifacts.bindings];
  const keymapOnly: PublicTypes.SytuiCommandDefinition[] = [];
  const renamed = new Map<string, string>();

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
      if (command.targetId === undefined && scene.targetId !== undefined) {
        // A targetless application command is global: folding its routes into a
        // node-targeted scene binding would make it fire only while that node
        // is focused. The scene binding keeps its own routes under a scoped
        // registry id (its semantic command still resolves through
        // commandTargets) and the application command keeps its own id.
        if (scene.id === command.id) {
          const scoped = scopedSceneCommandId(scene, bindings);
          renamed.set(`${String(scene.targetId)}:${scene.id}`, scoped);
          bindings[match.index] = Object.freeze({ ...scene, id: scoped });
        }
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
    ...(artifacts.commandTargets === undefined || renamed.size === 0
      ? {}
      : {
          commandTargets: Object.freeze(
            artifacts.commandTargets.map((target) => {
              const scoped = renamed.get(`${String(target.nodeId)}:${target.commandId}`);
              return scoped === undefined
                ? target
                : Object.freeze({ ...target, commandId: scoped });
            }),
          ),
        }),
  });
}

function scopedSceneCommandId(
  scene: PublicTypes.SytuiCommandDefinition,
  bindings: readonly PublicTypes.SytuiCommandDefinition[],
): string {
  const used = new Set<string>(bindings.map((binding) => binding.id));
  const base = `${scene.id}@${String(scene.targetId)}.${String(scene.actionId)}`.slice(0, 120);
  let candidate = base;
  for (let ordinal = 2; used.has(candidate); ordinal += 1) candidate = `${base}.${ordinal}`;
  return candidate;
}

function compatibleCommandIdentity(
  scene: PublicTypes.SytuiCommandDefinition,
  keymap: PublicTypes.SytuiCommandDefinition,
): boolean {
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
  scene: PublicTypes.SytuiCommandDefinition,
  keymap: PublicTypes.SytuiCommandDefinition,
): PublicTypes.SytuiCommandDefinition {
  const keyboardRoutes = mergeKeyboardRoutes(scene.keyboardRoutes, keymap.keyboardRoutes);
  const pointerRoutes = mergePointerRoutes(scene.pointerRoutes, keymap.pointerRoutes);
  return Object.freeze({
    ...scene,
    // Scene metadata wins; copy omitted keymap guards so the merge cannot widen access.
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
  scene: PublicTypes.SytuiCommandDefinition["keyboardRoutes"],
  keymap: PublicTypes.SytuiCommandDefinition["keyboardRoutes"],
): PublicTypes.SytuiCommandDefinition["keyboardRoutes"] {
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
  scene: PublicTypes.SytuiCommandDefinition["pointerRoutes"],
  keymap: PublicTypes.SytuiCommandDefinition["pointerRoutes"],
): PublicTypes.SytuiCommandDefinition["pointerRoutes"] {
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
  route: NonNullable<PublicTypes.SytuiCommandDefinition["keyboardRoutes"]>[number],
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
  left: NonNullable<PublicTypes.SytuiCommandDefinition["argumentSchema"]>,
  right: NonNullable<PublicTypes.SytuiCommandDefinition["argumentSchema"]>,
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
