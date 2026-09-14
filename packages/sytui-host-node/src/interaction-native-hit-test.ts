import type { HitTestResult, InteractionInput, InteractionResult } from "@sytui/core";
import type { InputNativeHitTest } from "./input-parser-types.ts";

export function resolveNativeHitTest(
  receipt: InputNativeHitTest | null | undefined,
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
  receipt: InputNativeHitTest | null | undefined,
  targetId: bigint,
): boolean | undefined {
  if (receipt === undefined) return undefined;
  if (receipt === null || receipt.targetId !== targetId) return false;
  return receipt.visibleRect.width > 0 && receipt.visibleRect.height > 0;
}
