import { logEvent } from "../logging.ts";
import type { NativeTerminalObservation } from "./native-public-types.ts";
import type { TerminalDimensions } from "./platform-adapter.ts";

let lastRefusal: string | null = null;

/**
 * Terminal-reported pixel dimensions are trusted only when the configured viewport equals the
 * live terminal size. A refusal is logged once per distinct pair, never per render.
 */
export function configuredViewportMatchesTerminal(
  configured: TerminalDimensions | undefined,
  observation: NativeTerminalObservation,
): boolean {
  if (
    configured === undefined ||
    (observation.columns === configured.columns && observation.rows === configured.rows)
  ) {
    lastRefusal = null;
    return true;
  }
  const key = `${configured.columns}x${configured.rows}/${observation.columns}x${observation.rows}`;
  if (key !== lastRefusal) {
    lastRefusal = key;
    logEvent("warn", "sytui.host.terminal-dimensions-refused", {
      code: "SYTUI_PLATFORM_ROUTE_MISMATCH",
      configuredColumns: configured.columns,
      configuredRows: configured.rows,
      terminalColumns: observation.columns,
      terminalRows: observation.rows,
    });
  }
  return false;
}
