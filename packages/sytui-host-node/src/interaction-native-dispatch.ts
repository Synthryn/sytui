import type { InteractionResult } from "@sytui/core";
import type { InputParserEvent } from "./input-parser-types.ts";

// Native authority can change while another interaction owns the async queue.
const guards = new WeakMap<object, () => InteractionResult<boolean>>();

export function attachNativeDispatchGuard(
  event: InputParserEvent,
  guard: () => InteractionResult<boolean>,
): void {
  guards.set(event, guard);
}

export function nativeDispatchGuard(
  event: InputParserEvent,
): (() => InteractionResult<boolean>) | undefined {
  return guards.get(event);
}
