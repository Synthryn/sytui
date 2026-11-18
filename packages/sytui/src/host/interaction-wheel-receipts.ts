import type { InteractionResult } from "../core/interaction-shared.ts";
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
  /**
   * The run to dispatch, asked for once when the host is about to dispatch it: a member may
   * have lost its authority while the run was queued, and the run then ends before it.
   */
  readonly admit: () => WheelBurst;
  receipts: readonly InteractionResult<InputInteractionReceipt>[] | null;
}

const routedWheelBursts = new WeakMap<InputMouseEvent, RoutedWheelBurst>();

export function routeWheelBurst(event: InputMouseEvent, admit: () => WheelBurst): RoutedWheelBurst {
  const routed: RoutedWheelBurst = { admit, receipts: null };
  routedWheelBursts.set(event, routed);
  return routed;
}

/** The first `count` members of `burst` with their summed delta. */
export function wheelBurstPrefix(burst: WheelBurst, count: number): WheelBurst {
  if (count >= burst.events.length) return burst;
  const events = burst.events.slice(0, count);
  const delta = events.reduce((sum, event) => sum + event.delta, 0);
  return Object.freeze({
    ...burst,
    events: Object.freeze(events),
    deltaRow: delta,
    delta,
    deltaColumn: events.reduce((sum, event) => sum + (event.deltaColumn ?? 0), 0),
  });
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
