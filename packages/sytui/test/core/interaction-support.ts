import type { CommandRegistry } from "../../src/core/interaction-commands.ts";
import type { InteractionTarget } from "../../src/core/interaction-events.ts";
import type { KeyboardRouter } from "../../src/core/interaction-keyboard.ts";
import { DEEP_FROZEN } from "../../src/core/interaction-prepared-private.ts";
import type {
  KeyboardUnhandledReason,
  CommandContext,
  CommandInvocation,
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
  parentId: bigint | null = null,
  disabled = false,
): InteractionTarget {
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

/** Freeze `value` all the way down and vouch for it, as the host does for a publication. */
export function deepFrozen<Value>(value: Value): Value {
  if (typeof value !== "object" || value === null) return value;
  for (const child of Object.values(value)) deepFrozen(child);
  DEEP_FROZEN.add(value);
  return Object.freeze(value);
}

export function requireInvocation(
  result: ReturnType<CommandRegistry["dispatch"]>,
): CommandInvocation {
  if (!result.ok) throw new Error(`unexpected command dispatch failure: ${result.error.code}`);
  return result.value;
}

export function unhandledResult(
  targetId: bigint,
  reason: KeyboardUnhandledReason,
): ReturnType<KeyboardRouter["dispatch"]> {
  return {
    ok: true,
    value: { targetId, command: null, event: null, handled: false, unhandledReason: reason },
  };
}
