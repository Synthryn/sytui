import type { InteractionInput } from "./interaction-events.ts";
import type { PointerOutcome, PointerRouter } from "./interaction-pointer.ts";
import type { KeyboardRouter } from "./interaction-keyboard.ts";
import type {
  CommandContext,
  CommandInput,
  InteractionResult,
  KeyStroke,
} from "./interaction-shared.ts";

export type InteractionAdmission = () => InteractionResult<boolean>;
const unrestrictedAdmission = Object.freeze({ ok: true as const, value: true });
const admissions = new WeakMap<object, InteractionAdmission>();
const cancellations = new WeakMap<
  object,
  (pointerId: number, admission: InteractionAdmission) => InteractionResult<PointerOutcome>
>();

function admit<Input extends object>(input: Input, admission?: InteractionAdmission): Input {
  if (admission === undefined) admissions.delete(input);
  else admissions.set(input, admission);
  return input;
}

export function admitInteractionInput<Input extends InteractionInput>(
  input: Input,
  admission?: InteractionAdmission,
): Input {
  return admit(input, admission);
}

export function admitCommandInput<Input extends CommandInput>(
  input: Input,
  admission?: InteractionAdmission,
): Input {
  return admit(input, admission);
}

export function commandAdmission(input: CommandInput): InteractionAdmission | undefined {
  return admissions.get(input);
}

export function checkInteractionAdmission(
  admission?: InteractionAdmission,
): InteractionResult<boolean> {
  return admission?.() ?? unrestrictedAdmission;
}

type KeyboardBurst = (
  sequence: readonly KeyStroke[],
  context: CommandContext,
  admission: InteractionAdmission,
) => InteractionResult<boolean>;
const keyboardBursts = new WeakMap<KeyboardRouter, KeyboardBurst>();

export function registerKeyboardBurst(keyboard: KeyboardRouter, resolve: KeyboardBurst): void {
  keyboardBursts.set(keyboard, resolve);
}

export function resolveAdmittedKeyboardBurst(
  keyboard: KeyboardRouter,
  sequence: readonly KeyStroke[],
  context: CommandContext,
  admission?: InteractionAdmission,
): InteractionResult<boolean> {
  if (admission === undefined)
    return Object.freeze({
      ok: true as const,
      value: keyboard.canConsumePrintableBurst(sequence, context),
    });
  const resolve = keyboardBursts.get(keyboard);
  if (resolve === undefined)
    throw new TypeError("guarded burst routing requires a registered keyboard router");
  return resolve(sequence, context, admission);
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
