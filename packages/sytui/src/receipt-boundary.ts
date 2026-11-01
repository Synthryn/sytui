import type {
  SytuiApp,
  SytuiCloseReport,
  SytuiRunReceipt,
  SytuiStepReceipt,
  SytuiWriteReceipt,
  SytuiInteractionDispatchResult,
} from "./index.ts";
import {
  adaptAppSnapshot as adaptIssuedAppSnapshot,
  adaptCloseReport as adaptIssuedCloseReport,
  adaptInteractionDispatchResult as adaptIssuedInteractionDispatchResult,
  adaptInteractionFocusResult as adaptIssuedInteractionFocusResult,
  adaptInteractionSnapshot as adaptIssuedInteractionSnapshot,
  adaptRunReceipt as adaptIssuedRunReceipt,
  adaptStepReceipt as adaptIssuedStepReceipt,
  adaptWriteReceipt as adaptIssuedWriteReceipt,
} from "./receipt-boundary-issuance.ts";
import { adaptPublicArray as adaptValidatedPublicArray } from "./receipt-boundary-validation.ts";

type PublicAppSnapshot = SytuiApp<never>["snapshot"];
type PublicInteractionSnapshot = SytuiApp<never>["interaction"]["snapshot"];

export function adaptAppSnapshot(value: unknown): PublicAppSnapshot {
  return adaptIssuedAppSnapshot(value);
}

export function adaptInteractionSnapshot(value: unknown): PublicInteractionSnapshot {
  return adaptIssuedInteractionSnapshot(value);
}

export function adaptInteractionDispatchResult(value: unknown): SytuiInteractionDispatchResult {
  return adaptIssuedInteractionDispatchResult(value);
}

export function adaptInteractionFocusResult(
  value: unknown,
): ReturnType<SytuiApp<never>["interaction"]["focus"]> {
  return adaptIssuedInteractionFocusResult(value);
}

export function adaptRunReceipt(value: unknown): SytuiRunReceipt {
  return adaptIssuedRunReceipt(value);
}

export function adaptStepReceipt(value: unknown): SytuiStepReceipt {
  return adaptIssuedStepReceipt(value);
}

export function adaptCloseReport(value: unknown): SytuiCloseReport {
  return adaptIssuedCloseReport(value);
}

export function adaptWriteReceipt(value: unknown): SytuiWriteReceipt {
  return adaptIssuedWriteReceipt(value);
}

export function adaptPublicArray<Value>(
  value: unknown,
  adapt: (value: unknown) => Value,
  label: string,
): readonly Value[] {
  return adaptValidatedPublicArray(value, adapt, label);
}
