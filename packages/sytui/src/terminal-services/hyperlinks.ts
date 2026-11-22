import type { Environment } from "../env/env.ts";
import type { SytuiEnvironment } from "../react/index.ts";
import type { SytuiTerminalEnvironment } from "../facade-types.ts";

// VTE added OSC 8 in 0.50, which VTE_VERSION encodes as 5000.
const VTE_OSC8_VERSION = 5000;
const OSC8_TERMINALS: readonly SytuiEnvironment["terminal"]["value"][] = [
  "ghostty",
  "iterm",
  "kitty",
  "konsole",
  "wezterm",
  "windows-terminal",
  "foot",
];

/** tmux parses and forwards OSC 8 from 3.4; `TERM_PROGRAM_VERSION` is its version there. */
function tmuxForwardsHyperlinks(environment: Environment): boolean {
  const match = /(\d+)\.(\d+)/u.exec(environment["TERM_PROGRAM_VERSION"] ?? "");
  if (environment["TERM_PROGRAM"] !== "tmux" || match === null) return false;
  const [major, minor] = [Number(match[1]), Number(match[2])];
  return major > 3 || (major === 3 && minor >= 4);
}

/**
 * Whether hyperlinks are written. `true` and `false` force the answer; `auto` is true for a terminal
 * known to open OSC 8 links, directly, over SSH (the sequence travels in the byte stream), or inside
 * Zellij or tmux 3.4+. Mosh and GNU screen drop the sequence, so they stay off.
 */
export function hyperlinksEnabled(
  setting: boolean | "auto",
  detected: SytuiEnvironment,
  environment: Environment,
): boolean {
  if (setting !== "auto") return setting;
  if (detected.mosh.value || detected.multiplexer.value === "screen") return false;
  if (detected.multiplexer.value === "tmux" && !tmuxForwardsHyperlinks(environment)) return false;
  const terminal = detected.terminal.value;
  if (terminal === "vte") {
    return Number(environment["VTE_VERSION"] ?? "0") >= VTE_OSC8_VERSION;
  }
  return OSC8_TERMINALS.includes(terminal);
}

/**
 * The terminal environment with OSC 8 declared, which is what lets the engine write links: the
 * route-scoped capability evidence the host seeds as `osc-8`. Unchanged when links are off or the
 * caller declared `osc8` itself; an unscoped capability declaration stays as given, since evidence
 * only applies to the route it names.
 */
export function withHyperlinks(
  environment: SytuiTerminalEnvironment | undefined,
  enabled: boolean,
  ambientRoute: NonNullable<SytuiTerminalEnvironment["route"]> | undefined,
): SytuiTerminalEnvironment | undefined {
  const declared = environment?.capabilities;
  if (!enabled || declared?.osc8 !== undefined) return environment;
  if (declared !== undefined && declared.route === undefined) return environment;
  const route = declared?.route ?? environment?.route ?? ambientRoute ?? "direct";
  return { ...environment, capabilities: { ...declared, route, osc8: true } };
}
