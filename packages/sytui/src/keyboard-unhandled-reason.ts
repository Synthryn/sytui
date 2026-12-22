import type { SytuiKeyboardOutcome } from "./public-types.ts";

export function adaptKeyboardUnhandledReason(
  value: unknown,
): Readonly<Partial<Pick<SytuiKeyboardOutcome, "unhandledReason">>> {
  if (value === undefined) return {};
  if (value !== "no-focused-target" && value !== "unknown-key" && value !== "unmatched-route") {
    throw new TypeError("invalid keyboard unhandled reason");
  }
  return { unhandledReason: value };
}
