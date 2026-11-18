/** @jsxImportSource @sytui-test/native-jsx */
import { ACCESSIBILITY_REVISION } from "../src/spec/index.ts";

import { createAccessibilitySnapshot } from "../src/core/accessibility.ts";

import {
  type InputInteractionArtifactSnapshot,
  type InputKeyEvent,
  type InputMouseEvent,
  type InputModifier,
} from "../src/host/index.ts";

import { isSytuiError, type SytuiError } from "../src/errors.ts";
import {
  createActionInteractionOptions,
  type SytuiInputBinding,
  type SytuiTextInputController,
} from "../src/input-binding.ts";
import type { SytuiInputPointerMetadata } from "../src/input-pointer.ts";
import type { SytuiCommandInvocation } from "../src/public-types.ts";

export function key(value: string, modifiers: readonly InputModifier[] = []): InputKeyEvent {
  return { key: value, modifiers, routeGeneration: "1", type: "key" };
}

export function mouse(
  action: InputMouseEvent["action"],
  column: number,
  row = 0,
  modifiers: readonly InputModifier[] = [],
): InputMouseEvent {
  return {
    action,
    button: "primary",
    column,
    delta: 0,
    modifiers,
    row,
    routeGeneration: "1",
    type: "mouse",
  };
}

export function requireMouseHandler(
  options: ReturnType<typeof createActionInteractionOptions>,
): NonNullable<NonNullable<typeof options>["onMouse"]> {
  const handler = options?.onMouse;
  if (handler === undefined) throw new Error("input pointer bridge was not installed");
  return handler;
}

export function requireAsyncMouseHandler(
  options: ReturnType<typeof createActionInteractionOptions>,
): NonNullable<NonNullable<typeof options>["onMouseAsync"]> {
  const handler = options?.onMouseAsync;
  if (handler === undefined) throw new Error("async input pointer bridge was not installed");
  return handler;
}

export function requiredValue<Value>(value: Value | undefined): Value {
  if (value === undefined) throw new Error("test value was not initialized");
  return value;
}

export function pointerInvocation(
  nodeId: bigint,
  phase: SytuiInputPointerMetadata["phase"],
  column: number,
  modifiers: SytuiInputPointerMetadata["modifiers"] = [],
): SytuiCommandInvocation & Readonly<{ readonly pointer: SytuiInputPointerMetadata }> {
  return {
    actionId: null,
    arguments: {},
    button: "primary",
    commandId: "editor.focus",
    gesture: phase === "move" ? "drag" : "activate",
    inputRoute: "pointer",
    pointer: { phase, column, deltaColumn: 0, row: 0, deltaRow: 0, modifiers },
    targetId: nodeId,
  };
}

export function emptyAccessibility(): InputInteractionArtifactSnapshot["accessibility"] {
  return {
    spec: { contractId: "accessibility", revision: ACCESSIBILITY_REVISION },
    sessionGeneration: "0",
    revision: "0",
    focusedNodeId: null,
    nodes: [],
    textualProjection: [],
    liveUpdates: [],
    fullResync: false,
  };
}

export function emptyArtifacts(
  commandTargets: NonNullable<InputInteractionArtifactSnapshot["commandTargets"]>,
): InputInteractionArtifactSnapshot {
  return {
    accessibility: emptyAccessibility(),
    bindings: [],
    commandTargets,
    focusOrder: [],
    focusScopes: [],
    hitRegions: [],
    parents: [],
    sceneRevision: "0",
    sessionGeneration: "0",
    targets: [],
  };
}

export function pointerArtifacts(firstColumn: number): InputInteractionArtifactSnapshot {
  const accessibility = createAccessibilitySnapshot({
    focusedNodeId: null,
    fullResync: true,
    nodes: [
      {
        id: 30n,
        parentId: null,
        role: "textbox",
        name: "first pointer input",
        state: { checked: null, disabled: false, expanded: null, selected: false },
      },
      {
        id: 31n,
        parentId: null,
        role: "textbox",
        name: "second pointer input",
        state: { checked: null, disabled: false, expanded: null, selected: false },
      },
    ],
    revision: 0n,
    sessionGeneration: 0n,
  });
  if (!accessibility.ok) throw new Error(accessibility.error.code);
  const base = emptyArtifacts([]);
  return {
    ...base,
    accessibility: accessibility.value,
    hitRegions: [
      {
        targetId: 30n,
        ownerId: 30n,
        rect: { column: firstColumn, row: 0, width: 8, height: 1 },
        layer: "content",
        paintOrder: 0,
        pointerEvents: "auto",
        visible: true,
      },
      {
        targetId: 31n,
        ownerId: 31n,
        rect: { column: firstColumn === 0 ? 8 : 0, row: 0, width: 8, height: 1 },
        layer: "content",
        paintOrder: 1,
        pointerEvents: "auto",
        visible: true,
      },
    ],
  };
}

export function bridge(
  binding: SytuiInputBinding,
  artifacts: InputInteractionArtifactSnapshot,
): NonNullable<NonNullable<ReturnType<typeof createActionInteractionOptions>>["onKey"]> {
  const options = createActionInteractionOptions(
    undefined,
    undefined,
    undefined,
    [binding],
    () => artifacts,
    () => binding.nodeId,
  );
  if (options?.onKey === undefined) throw new Error("input key bridge was not installed");
  return options.onKey;
}

export type ActionCommandHandler = NonNullable<
  NonNullable<ReturnType<typeof createActionInteractionOptions>>["onCommandAsync"]
>;

export function requireActionCommandHandler(
  options: ReturnType<typeof createActionInteractionOptions>,
): ActionCommandHandler {
  const handler = options?.onCommandAsync;
  if (handler === undefined) throw new Error("action bridge was not installed");
  return handler;
}

export function requireAsyncKeyHandler(
  options: ReturnType<typeof createActionInteractionOptions>,
): NonNullable<NonNullable<ReturnType<typeof createActionInteractionOptions>>["onKeyAsync"]> {
  const handler = options?.onKeyAsync;
  if (handler === undefined) throw new Error("async input key bridge unavailable");
  return handler;
}

export function requireAsyncTextHandler(
  options: ReturnType<typeof createActionInteractionOptions>,
): NonNullable<NonNullable<ReturnType<typeof createActionInteractionOptions>>["onTextAsync"]> {
  const handler = options?.onTextAsync;
  if (handler === undefined) throw new Error("async input text bridge unavailable");
  return handler;
}

export function requirePasteHandler(
  options: ReturnType<typeof createActionInteractionOptions>,
): NonNullable<NonNullable<ReturnType<typeof createActionInteractionOptions>>["onPaste"]> {
  const handler = options?.onPaste;
  if (handler === undefined) throw new Error("input paste bridge unavailable");
  return handler;
}

export function requireAsyncPasteHandler(
  options: ReturnType<typeof createActionInteractionOptions>,
): NonNullable<NonNullable<ReturnType<typeof createActionInteractionOptions>>["onPasteAsync"]> {
  const handler = options?.onPasteAsync;
  if (handler === undefined) throw new Error("async input paste bridge unavailable");
  return handler;
}

export function requireSytuiError(value: unknown): SytuiError {
  if (!isSytuiError(value)) throw new Error("expected a public SyTUI error");
  return value;
}

export function requireInputHandlers(
  options: ReturnType<typeof createActionInteractionOptions>,
): Readonly<{
  readonly onKey: NonNullable<NonNullable<typeof options>["onKey"]>;
  readonly onText: NonNullable<NonNullable<typeof options>["onText"]>;
}> {
  const onKey = options?.onKey;
  const onText = options?.onText;
  if (onKey === undefined) throw new Error("input keyboard bridge was not installed");
  if (onText === undefined) throw new Error("input text bridge was not installed");
  return { onKey, onText };
}

export function structuralPasteController(commandIds: string[]): SytuiTextInputController {
  return {
    snapshot: { focused: true },
    dispatch: (input) => {
      if (input.kind === "command") {
        commandIds.push(input.commandId);
        return {
          ok: false as const,
          error: {
            code: "controller-invalid-input",
            operation: input.commandId,
            expected: ["text within maxLength"],
            received: [input.text ?? ""],
            remedy: "shorten the pasted text",
          },
        };
      }
      return { ok: true as const, value: undefined };
    },
  };
}
