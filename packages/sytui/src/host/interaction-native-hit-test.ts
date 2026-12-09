import type { HitTestResult } from "../core/interaction-pointer.ts";
import type { InteractionInput } from "../core/interaction-events.ts";
import type { InteractionResult } from "../core/interaction-shared.ts";
import type { InputMouseEvent } from "./input-types.ts";

export interface ValidatedNativeHitTest {
  readonly targetId: bigint;
  readonly ownerId: bigint;
  readonly column: number;
  readonly row: number;
  readonly visibleRect: Readonly<{
    readonly column: number;
    readonly row: number;
    readonly width: number;
    readonly height: number;
  }>;
  readonly layer: "content" | "chrome" | "popover" | "modal" | "system";
  readonly paintOrder: number;
  readonly captured: boolean;
  readonly selectionStartAllowed: boolean;
  readonly pointerId: number;
}

const nativeHitTests = new WeakMap<object, ValidatedNativeHitTest | null>();

export function attachNativeHitTest(
  event: InputMouseEvent,
  receipt: ValidatedNativeHitTest | null,
): void {
  nativeHitTests.set(event, receipt);
}

/** Forgets the receipt: the host hit-tests the event against its current artifacts. */
export function detachNativeHitTest(event: InputMouseEvent): void {
  nativeHitTests.delete(event);
}

/** Makes `to` carry exactly the receipt `from` carries, or none. */
export function copyNativeHitTest(from: InputMouseEvent, to: InputMouseEvent): void {
  if (from === to) return;
  const receipt = nativeHitTests.get(from);
  if (receipt === undefined) nativeHitTests.delete(to);
  else nativeHitTests.set(to, receipt);
}

export function nativeHitTestFor(
  event: InputMouseEvent,
): ValidatedNativeHitTest | null | undefined {
  return nativeHitTests.get(event);
}

/**
 * Forwards the Rust selection policy for one pointer event. Events without a
 * native hit receipt (no native authority) never block selection.
 */
export function nativeSelectionStartAllowed(event: InputMouseEvent): boolean {
  return nativeHitTests.get(event)?.selectionStartAllowed ?? true;
}

export function resolveNativeHitTest(
  receipt: ValidatedNativeHitTest | null | undefined,
  input: Extract<InteractionInput, { readonly kind: "pointer" | "wheel" }>,
): InteractionResult<HitTestResult | null> | undefined {
  if (receipt === undefined) return undefined;
  if (receipt === null) return Object.freeze({ ok: true as const, value: null });
  return Object.freeze({
    ok: true as const,
    value: Object.freeze({
      targetId: receipt.targetId,
      ownerId: receipt.ownerId,
      column: input.column,
      row: input.row,
      visibleRect: Object.freeze({ ...receipt.visibleRect }),
      layer: receipt.layer,
    }),
  });
}

export function nativeCaptureEligible(
  receipt: ValidatedNativeHitTest | null | undefined,
  targetId: bigint,
): boolean | undefined {
  if (receipt === undefined) return undefined;
  if (receipt === null || receipt.targetId !== targetId) return false;
  return receipt.visibleRect.width > 0 && receipt.visibleRect.height > 0;
}
