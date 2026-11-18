import type { SytuiKeyboardOutcome } from "./public-types.ts";

/** Validate the optional diagnostic carried by a keyboard outcome receipt. */
export function adaptKeyboardUnhandledReason(
  value: unknown,
): Readonly<Partial<Pick<SytuiKeyboardOutcome, "unhandledReason">>> {
  if (value === undefined) return {};
  if (value !== "no-focused-target" && value !== "unknown-key" && value !== "unmatched-route") {
    throw new TypeError("invalid keyboard unhandled reason");
  }
  return { unhandledReason: value };
}
