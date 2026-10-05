import type { InteractionInput } from "./interaction-events.ts";
import type { PointerOutcome, PointerRouter } from "./interaction-pointer.ts";
import type { InteractionResult } from "./interaction-shared.ts";

export type InteractionAdmission = () => InteractionResult<boolean>;
const admissions = new WeakMap<object, InteractionAdmission>();
const cancellations = new WeakMap<
  object,
  (pointerId: number, admission: InteractionAdmission) => InteractionResult<PointerOutcome>
>();

export function admitInteractionInput<Input extends InteractionInput>(
  input: Input,
  admission?: InteractionAdmission,
): Input {
  if (admission === undefined) admissions.delete(input);
  else admissions.set(input, admission);
  return input;
}

export function interactionAdmission(input: InteractionInput): InteractionAdmission | undefined {
  return admissions.get(input);
}

export function registerPointerCancellation(
  pointer: object,
  cancel: (pointerId: number, admission: InteractionAdmission) => InteractionResult<PointerOutcome>,
): void {
  cancellations.set(pointer, cancel);
}

export function cancelInteractionPointer(
  pointer: PointerRouter,
  pointerId: number,
  admission?: InteractionAdmission,
): InteractionResult<PointerOutcome> {
  if (admission === undefined) return pointer.cancel(pointerId);
  const cancel = cancellations.get(pointer);
  if (cancel === undefined)
    throw new TypeError("guarded cancellation requires a registered pointer router");
  return cancel(pointerId, admission);
}
