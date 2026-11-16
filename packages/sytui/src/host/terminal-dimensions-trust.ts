import type { NativeTerminalObservation } from "./native-public-types.ts";
import type { TerminalDimensions } from "./platform-adapter.ts";

/** Terminal-reported pixel dimensions are trusted only when the configured viewport equals the live terminal size. */
export function configuredViewportMatchesTerminal(
  configured: TerminalDimensions | undefined,
  observation: NativeTerminalObservation,
): boolean {
  return (
    configured === undefined ||
    (observation.columns === configured.columns && observation.rows === configured.rows)
  );
}
