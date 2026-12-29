import type { SytuiEnvironment } from "../react/index.ts";
import type { SytuiTerminalEnvironment } from "../facade-types.ts";

/**
 * Whether `textScale` text is drawn through Kitty's text sizing protocol (OSC 66). It needs the
 * opt-in and Kitty itself, directly or over SSH (the sequence travels in the byte stream). A
 * multiplexer or Mosh sits between the app and the terminal and does not pass the sequence on.
 * A terminal the engine owns is also asked its version: Kitty before 0.40 gets unscaled text.
 */
export function textSizingEnabled(
  setting: boolean | undefined,
  detected: SytuiEnvironment,
): boolean {
  return (
    setting === true &&
    detected.terminal.value === "kitty" &&
    detected.multiplexer.value === null &&
    !detected.mosh.value
  );
}

/**
 * The terminal environment with text sizing declared. It sets `textSizing` rather than capability
 * evidence, so nothing else about the terminal changes. Unchanged when sizing is off or the caller
 * already declared it.
 */
export function withTextSizing(
  environment: SytuiTerminalEnvironment | undefined,
  enabled: boolean,
): SytuiTerminalEnvironment | undefined {
  if (!enabled || environment?.capabilities?.textSizing !== undefined) return environment;
  if (environment?.textSizing !== undefined) return environment;
  return { ...environment, textSizing: true };
}
