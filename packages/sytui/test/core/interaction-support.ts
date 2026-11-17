import type { CommandRegistry } from "../../src/core/interaction-commands.ts";

import type { KeyboardRouter } from "../../src/core/interaction-keyboard.ts";

import {
  type KeyboardUnhandledReason,
  type CommandContext,
  type CommandInvocation,
} from "../../src/core/interaction-shared.ts";

export const context: CommandContext = {
  focusedNodeId: 2n,
  modalScopeId: null,
  selectedNodeIds: [],
  inputRoute: "keyboard",
};

export function stroke(
  name: string,
  modifiers: readonly ("alt" | "control" | "meta" | "shift")[] = [],
) {
  return { key: name, modifiers };
}

export function pointerTarget(
  nodeId: bigint,
  parentId: bigint | null,
  disabled = false,
): {
  readonly nodeId: bigint;
  readonly parentId: bigint | null;
  readonly layer: "content";
  readonly visible: true;
  readonly pointerEvents: "auto";
  readonly focusable: true;
  readonly disabled: boolean;
} {
  return {
    nodeId,
    parentId,
    layer: "content",
    visible: true,
    pointerEvents: "auto",
    focusable: true,
    disabled,
  };
}

export function requireInvocation(
  result: ReturnType<CommandRegistry["dispatch"]>,
): CommandInvocation {
  if (!result.ok) throw new Error(`unexpected command dispatch failure: ${result.error.code}`);
  return result.value;
}

export function unhandled(
  reason: KeyboardUnhandledReason,
): Readonly<{ readonly unhandledReason: KeyboardUnhandledReason }> {
  return { unhandledReason: reason };
}

export function unhandledResult(
  targetId: bigint,
  reason: KeyboardUnhandledReason,
): ReturnType<KeyboardRouter["dispatch"]> {
  return {
    ok: true,
    value: { targetId, command: null, event: null, handled: false, ...unhandled(reason) },
  };
}
