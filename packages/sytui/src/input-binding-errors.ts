import { SytuiAppError } from "./errors.ts";

export function inputFailure(expected: string, received: string, remedy: string): SytuiAppError {
  return new SytuiAppError({
    code: "SYTUI_APP_INPUT_FAILURE",
    message: received,
    remedy,
    cause: `expected ${expected}; received ${received}`,
  });
}
