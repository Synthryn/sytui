import type { InteractionResult } from "../core/index.ts";
import type { InputInteractionReceipt } from "./interaction-host.ts";
import type { InputMouseEvent } from "./index.ts";
import type { WheelBurst } from "./interaction-wheel.ts";
import {
  invokeInputAsync,
  invokeInputSync,
  type InputInteractionLifecycle,
} from "./interaction-handlers.ts";
import { failure } from "./interaction-dispatch-support.ts";

/**
 * A burst the native route dispatches as its first event. The host dispatches the summed delta
 * once and leaves one receipt per member here.
 */
export interface RoutedWheelBurst {
  readonly burst: WheelBurst;
  receipts: readonly InteractionResult<InputInteractionReceipt>[] | null;
}

const routedWheelBursts = new WeakMap<InputMouseEvent, RoutedWheelBurst>();

export function routeWheelBurst(event: InputMouseEvent, burst: WheelBurst): RoutedWheelBurst {
  const routed: RoutedWheelBurst = { burst, receipts: null };
  routedWheelBursts.set(event, routed);
  return routed;
}

export function routedWheelBurst(event: InputMouseEvent): RoutedWheelBurst | undefined {
  return routedWheelBursts.get(event);
}

export function releaseRoutedWheelBurst(event: InputMouseEvent): void {
  routedWheelBursts.delete(event);
}

export function repeatWheelReceipt(
  event: InputMouseEvent,
  first: InputInteractionReceipt,
  onMouse: ((event: InputMouseEvent) => boolean | void) | undefined,
  onMouseAsyncConfigured: boolean,
  receipt: (
    event: InputMouseEvent,
    handled: boolean,
    targetId: bigint | null,
  ) => InteractionResult<InputInteractionReceipt>,
): InteractionResult<InputInteractionReceipt> {
  if (first.command !== null) return receipt(event, first.handled, first.targetId);
  const fallback = invokeInputSync("mouse", onMouse, event, onMouseAsyncConfigured);
  if (!fallback.ok) return failure(fallback.error);
  const handled = onMouse === undefined && !onMouseAsyncConfigured ? first.handled : fallback.value;
  return receipt(event, handled, first.targetId);
}

export async function repeatWheelReceiptAsync(
  event: InputMouseEvent,
  first: InputInteractionReceipt,
  onMouse: ((event: InputMouseEvent) => boolean | void) | undefined,
  onMouseAsync:
    | ((
        event: InputMouseEvent,
        context?: { readonly signal: AbortSignal },
      ) => boolean | void | Promise<boolean | void>)
    | undefined,
  lifecycle: InputInteractionLifecycle,
  receipt: (
    event: InputMouseEvent,
    handled: boolean,
    targetId: bigint | null,
  ) => InteractionResult<InputInteractionReceipt>,
): Promise<InteractionResult<InputInteractionReceipt>> {
  if (first.command !== null) return receipt(event, first.handled, first.targetId);
  const fallback = await invokeInputAsync("mouse", onMouseAsync ?? onMouse, event, lifecycle);
  if (!fallback.ok) return failure(fallback.error);
  const handled =
    onMouse === undefined && onMouseAsync === undefined ? first.handled : fallback.value;
  return receipt(event, handled, first.targetId);
}
