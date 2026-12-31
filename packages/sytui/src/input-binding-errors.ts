import { SytuiAppError } from "./errors.ts";
import { isRecord } from "./runtime/guards.ts";

export function inputFailure(expected: string, received: string, remedy: string): SytuiAppError {
  return new SytuiAppError({
    code: "SYTUI_APP_INPUT_FAILURE",
    message: received,
    remedy,
    cause: `expected ${expected}; received ${received}`,
  });
}

/** A plain JavaScript caller can pass anything; the message names the entry and the field. */
export function checkInputBinding(binding: unknown, name: string): void {
  if (!isRecord(binding) || !isRecord(binding.controller)) {
    throw inputFailure(
      `${name} to be an object with a nodeId and a controller`,
      `${name} is not an object with a nodeId and a controller`,
      "pass { nodeId, controller }, such as a binding made by useTextInput()",
    );
  }
  const { nodeId } = binding;
  if (typeof nodeId !== "bigint" || nodeId < 0n || nodeId > 18_446_744_073_709_551_615n) {
    throw inputFailure(
      `${name}.nodeId to be a bigint within the scene range`,
      `${name}.nodeId is ${typeof nodeId === "bigint" ? "out of range" : `not a bigint (got ${typeof nodeId})`}`,
      "use a non-negative bigint no greater than 18446744073709551615",
    );
  }
}
