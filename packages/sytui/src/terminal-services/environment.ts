import { drawnRoute, terminalReplies } from "../capabilities.ts";
import { processEnvironment, type Environment } from "../env/env.ts";
import { runsUnderMoshServer } from "./mosh-server.ts";
import type {
  SytuiCapabilityInspection,
  SytuiDetection,
  SytuiEnvironment,
  SytuiGraphicsRoute,
  SytuiMultiplexer,
  SytuiTerminalName,
  SytuiTerminalReplies,
} from "../react/index.ts";

export interface DetectEnvironmentOptions {
  /** The variables to read; defaults to the process environment. */
  readonly environment?: Environment;
  /** Probe evidence of the running app; without it every field comes from variables alone. */
  readonly capabilities?: Pick<SytuiCapabilityInspection, "get">;
  /** The terminal's own answers; they outrank what the variables suggest. */
  readonly replies?: SytuiTerminalReplies | null;
}

function firstSet(environment: Environment, names: readonly string[]): string | undefined {
  return names.find((name) => (environment[name] ?? "") !== "");
}

const undetermined = <Value>(value: Value, source: string): SytuiDetection<Value> =>
  Object.freeze({ value, confidence: "unknown", source });
const inferred = <Value>(value: Value, source: string): SytuiDetection<Value> =>
  Object.freeze({ value, confidence: "inferred", source });
const declared = <Value>(value: Value, source: string): SytuiDetection<Value> =>
  Object.freeze({ value, confidence: "declared", source });
const observed = <Value>(value: Value, source: string): SytuiDetection<Value> =>
  Object.freeze({ value, confidence: "observed", source });

const SSH_VARIABLES = ["SSH_TTY", "SSH_CONNECTION", "SSH_CLIENT"] as const;
const MOSH_VARIABLES = ["MOSH_CONNECTION", "MOSH_IP", "MOSH_PORT"] as const;

// Order is the precedence when markers nest: a multiplexer that rewrites the stream (tmux,
// screen) sits closer to the app than a host that only hosts the terminal.
const MULTIPLEXER_MARKERS: readonly (readonly [SytuiMultiplexer, readonly string[]])[] = [
  ["tmux", ["TMUX"]],
  ["screen", ["STY"]],
  ["zellij", ["ZELLIJ", "ZELLIJ_SESSION_NAME"]],
  ["herdr", ["HERDR_PANE_ID", "HERDR_WORKSPACE_ID"]],
  ["cmux", ["CMUX_SURFACE_ID", "CMUX_WORKSPACE_ID"]],
  ["rex", ["REX_BLOCK", "REX_SESSION", "REX_SERVER"]],
];

const TERM_PROGRAMS: Readonly<Record<string, SytuiTerminalName>> = {
  apple_terminal: "apple",
  ghostty: "ghostty",
  "iterm.app": "iterm",
  rex: "rex",
  rio: "rio",
  vscode: "vscode",
  warpterminal: "warp",
  wezterm: "wezterm",
  zed: "zed",
};

const TERMINAL_MARKERS: readonly (readonly [SytuiTerminalName, readonly string[]])[] = [
  ["kitty", ["KITTY_WINDOW_ID"]],
  ["ghostty", ["GHOSTTY_RESOURCES_DIR"]],
  ["wezterm", ["WEZTERM_PANE", "WEZTERM_EXECUTABLE"]],
  ["iterm", ["ITERM_SESSION_ID"]],
  ["alacritty", ["ALACRITTY_SOCKET"]],
  ["windows-terminal", ["WT_SESSION"]],
  ["konsole", ["KONSOLE_VERSION"]],
  ["vte", ["VTE_VERSION"]],
  ["rex", ["REX_BLOCK", "REX_SESSION", "REX_SERVER"]],
  // Last: terminals started from these two inherit their variables.
  ["mlterm", ["MLTERM"]],
  ["xterm", ["XTERM_VERSION"]],
];

/** Prefixes of the version reply, lowercased. */
const VERSION_NAMES: readonly (readonly [string, SytuiTerminalName])[] = [
  ["kitty(", "kitty"],
  ["ghostty", "ghostty"],
  ["wezterm", "wezterm"],
  ["iterm2", "iterm"],
  ["foot(", "foot"],
  ["konsole", "konsole"],
  ["vte(", "vte"],
  ["xterm(", "xterm"],
  ["mlterm", "mlterm"],
  ["warp", "warp"],
  ["rio ", "rio"],
  ["rex", "rex"],
];

/** The variables that identify a terminal, reported as they are. */
const REPORTED_VARIABLES = [
  "TERM",
  "TERM_PROGRAM",
  "TERM_PROGRAM_VERSION",
  "LC_TERMINAL",
  "LC_TERMINAL_VERSION",
  "COLORTERM",
  "KONSOLE_VERSION",
  "VTE_VERSION",
  "XTERM_VERSION",
] as const;

function terminalFromVersion(version: string): SytuiTerminalName | undefined {
  const lower = version.toLowerCase();
  return VERSION_NAMES.find(([prefix]) => lower.startsWith(prefix))?.[1];
}

function terminalFromTerm(term: string): SytuiTerminalName | undefined {
  if (term === "xterm-kitty") return "kitty";
  if (term === "xterm-ghostty") return "ghostty";
  if (term === "wezterm") return "wezterm";
  if (term === "alacritty" || term.startsWith("alacritty-")) return "alacritty";
  if (term === "foot" || term.startsWith("foot-")) return "foot";
  return undefined;
}

function detectMultiplexer(environment: Environment): SytuiDetection<SytuiMultiplexer | null> {
  for (const [name, variables] of MULTIPLEXER_MARKERS) {
    const marker = firstSet(environment, variables);
    if (marker !== undefined) return declared(name, marker);
  }
  const term = environment["TERM"] ?? "";
  if (environment["TERM_PROGRAM"] === "tmux" || term === "tmux" || term.startsWith("tmux-")) {
    return inferred("tmux", "TERM_PROGRAM or TERM names tmux");
  }
  if (term === "screen" || term.startsWith("screen-") || term.startsWith("screen.")) {
    return inferred("screen", `TERM=${term}`);
  }
  return inferred(null, "no multiplexer variable");
}

function detectTerminal(
  environment: Environment,
  carried: boolean,
): SytuiDetection<SytuiTerminalName> {
  // Variables a multiplexer or an SSH hop carried over name the terminal that started it,
  // which may no longer be the one attached.
  const direct = (value: SytuiTerminalName, source: string): SytuiDetection<SytuiTerminalName> =>
    carried ? inferred(value, `${source} (may be carried over)`) : declared(value, source);
  const program = environment["TERM_PROGRAM"];
  const named = program === undefined ? undefined : TERM_PROGRAMS[program.toLowerCase()];
  if (named !== undefined) return direct(named, `TERM_PROGRAM=${program ?? ""}`);
  for (const [name, variables] of TERMINAL_MARKERS) {
    const marker = firstSet(environment, variables);
    if (marker !== undefined) return direct(name, marker);
  }
  if (environment["LC_TERMINAL"] === "iTerm2") return inferred("iterm", "LC_TERMINAL=iTerm2");
  const term = environment["TERM"] ?? "";
  const fromTerm = terminalFromTerm(term);
  if (fromTerm !== undefined) return inferred(fromTerm, `TERM=${term}`);
  return undetermined("unknown", "no terminal marker");
}

const KITTY_GRAPHICS: readonly SytuiTerminalName[] = ["kitty", "ghostty", "rex", "wezterm"];
// WezTerm speaks the protocol but ships it off.
const KITTY_KEYBOARD: readonly SytuiTerminalName[] = [
  "alacritty",
  "foot",
  "ghostty",
  "iterm",
  "kitty",
  "rex",
];
const LEGACY_KEYBOARD: readonly SytuiTerminalName[] = ["apple", "konsole", "vte", "xterm"];
const OSC52: readonly SytuiTerminalName[] = [
  "alacritty",
  "foot",
  "ghostty",
  "kitty",
  "rex",
  "wezterm",
  "windows-terminal",
];
// Konsole takes some writes without setting the clipboard, so it is left unknown.
// iTerm2 gates OSC 52 behind a profile setting and VS Code's terminal behind a user setting.
const OSC52_UNAVAILABLE: readonly SytuiTerminalName[] = ["apple", "vte"];

// Terminals that answer the version query and draw sextants from shapes of their own, whatever
// the font holds. Others may show a missing-glyph box.
const OWN_SEXTANTS: readonly SytuiTerminalName[] = [
  "foot",
  "ghostty",
  "kitty",
  "konsole",
  "vte",
  "wezterm",
];

/** True only on the terminal's own answer: variables can name a terminal that is not attached. */
export function drawsSextants(terminal: SytuiDetection<SytuiTerminalName>): boolean {
  return terminal.confidence === "observed" && OWN_SEXTANTS.includes(terminal.value);
}

/**
 * For a running app, the route its frames are laid out for, so that what reads it agrees with what
 * is drawn; else what the proof says, else what the variables suggest.
 */
function detectRenderer(
  terminal: SytuiTerminalName,
  route: SytuiDetection<SytuiGraphicsRoute>,
  capabilities: DetectEnvironmentOptions["capabilities"],
): SytuiDetection<"cell" | "kitty" | "unknown"> {
  const images = capabilities?.get("images").state;
  const drawn = capabilities === undefined ? null : drawnRoute(capabilities);
  if (drawn === "pixels") {
    return images === "observed"
      ? observed("kitty", "capability: images")
      : inferred("kitty", "frames are laid out for pixels while graphics are proven");
  }
  if (drawn === "cells") {
    return images === "unsupported"
      ? observed("cell", "capability: images")
      : inferred("cell", "frames are drawn in cells until graphics are proven");
  }
  if (images === "observed") return observed("kitty", "capability: images");
  if (images === "unsupported") return observed("cell", "capability: images");
  if (route.value === "tmux-kitty") return declared("kitty", route.source);
  if (route.value !== "direct" && route.value !== "ssh") {
    return inferred("cell", `${route.value} route stays on cells without proof`);
  }
  if (KITTY_GRAPHICS.includes(terminal)) {
    return inferred("kitty", `${terminal} speaks the Kitty graphics protocol`);
  }
  // Before the first frame, only a terminal known to speak the protocol is laid out for pixels.
  return drawn === "expected"
    ? inferred("cell", "graphics are probed as the app starts")
    : undetermined("unknown", "graphics are probed when the app starts");
}

function detectGraphics(
  environment: Environment,
  terminal: SytuiTerminalName,
  multiplexer: SytuiMultiplexer | null,
  mosh: boolean,
  ssh: boolean,
  capabilities: DetectEnvironmentOptions["capabilities"],
): SytuiEnvironment["graphics"] {
  const kittyOptIn =
    environment["SYTUI_GRAPHICS"] === "kitty" || environment["SYTUI_RENDERER"] === "kitty";
  let route: SytuiDetection<SytuiGraphicsRoute>;
  if (environment["SYTUI_RENDERER"] === "cell") {
    route = declared("cell-override", "SYTUI_RENDERER=cell");
  } else if (mosh) {
    route = declared("mosh", "MOSH_* or mosh-server");
  } else if (multiplexer === "tmux" && kittyOptIn) {
    route = declared("tmux-kitty", "TMUX with SYTUI_GRAPHICS or SYTUI_RENDERER=kitty");
  } else if (multiplexer === "rex" && kittyOptIn) {
    route = ssh
      ? declared("ssh", "REX_* with SYTUI_GRAPHICS or SYTUI_RENDERER=kitty over SSH")
      : declared("direct", "REX_* with SYTUI_GRAPHICS or SYTUI_RENDERER=kitty");
  } else if (
    multiplexer === "tmux" ||
    multiplexer === "screen" ||
    multiplexer === "zellij" ||
    multiplexer === "rex"
  ) {
    route = declared("multiplexer", `${multiplexer} marker`);
  } else if (ssh) {
    route = declared("ssh", "SSH_*");
  } else {
    route = inferred("direct", "no multiplexer, Mosh or SSH marker");
  }
  return Object.freeze({ renderer: detectRenderer(terminal, route, capabilities), route });
}

function legacyKeyboard(source: string): Pick<SytuiEnvironment, "keyboardProtocol" | "superKey"> {
  return {
    keyboardProtocol: inferred("legacy", source),
    superKey: inferred("unavailable", source),
  };
}

function detectKeyboard(
  terminal: SytuiTerminalName,
  multiplexer: SytuiMultiplexer | null,
  mosh: boolean,
): Pick<SytuiEnvironment, "keyboardProtocol" | "superKey"> {
  if (mosh) return legacyKeyboard("Mosh does not carry the Kitty keyboard protocol");
  if (multiplexer === "tmux" || multiplexer === "screen") {
    return legacyKeyboard(`${multiplexer} does not relay the Kitty keyboard protocol`);
  }
  if (KITTY_KEYBOARD.includes(terminal)) {
    const source = `${terminal} speaks the Kitty keyboard protocol`;
    return {
      keyboardProtocol: inferred("kitty", source),
      superKey: inferred("unbound-only", source),
    };
  }
  if (LEGACY_KEYBOARD.includes(terminal))
    return legacyKeyboard(`${terminal} has no Kitty keyboard protocol`);
  const source = terminal === "wezterm" ? "WezTerm ships the protocol off" : "terminal not known";
  return {
    keyboardProtocol: undetermined("unknown", source),
    superKey: undetermined("unknown", source),
  };
}

function detectClipboard(
  terminal: SytuiTerminalName,
  mosh: boolean,
  capabilities: DetectEnvironmentOptions["capabilities"],
): SytuiEnvironment["clipboard"] {
  const record = capabilities?.get("clipboard");
  if (record?.state === "observed") return observed("osc52", "capability: clipboard");
  if (record?.state === "unsupported") return observed("unavailable", "capability: clipboard");
  if (mosh) return inferred("unavailable", "Mosh drops OSC 52");
  if (OSC52.includes(terminal)) return inferred("osc52", `${terminal} accepts OSC 52 writes`);
  if (OSC52_UNAVAILABLE.includes(terminal))
    return inferred("unavailable", `${terminal} ignores OSC 52`);
  return undetermined("unknown", "OSC 52 support depends on terminal settings");
}

const NOTIFICATION_ROUTES: Readonly<
  Record<SytuiTerminalName, readonly [SytuiEnvironment["notifications"]["value"], string]>
> = {
  kitty: ["osc99", "kitty notification protocol"],
  ghostty: ["osc9", "ghostty reads OSC 9"],
  wezterm: ["osc9", "wezterm reads OSC 9"],
  iterm: ["osc9", "iterm reads OSC 9"],
  rex: ["osc9", "rex reads OSC 9"],
  foot: ["osc777", "foot reads OSC 777"],
  apple: ["none", "apple has no notification sequence"],
  vscode: ["none", "vscode has no notification sequence"],
  "windows-terminal": ["osc777", "windows-terminal reads OSC 777 from 1.26, when enabled"],
  mlterm: ["osc777", "fallback: terminals that do not read it ignore it"],
  rio: ["osc777", "fallback: terminals that do not read it ignore it"],
  warp: ["osc777", "fallback: terminals that do not read it ignore it"],
  xterm: ["osc777", "fallback: terminals that do not read it ignore it"],
  zed: ["osc777", "fallback: terminals that do not read it ignore it"],
  alacritty: ["osc777", "fallback: terminals that do not read it ignore it"],
  konsole: ["osc777", "fallback: terminals that do not read it ignore it"],
  vte: ["osc777", "fallback: terminals that do not read it ignore it"],
  unknown: ["osc777", "fallback: terminals that do not read it ignore it"],
};

function detectNotifications(
  terminal: SytuiTerminalName,
  mosh: boolean,
): SytuiEnvironment["notifications"] {
  if (mosh) return inferred("none", "Mosh drops unknown OSC sequences");
  const [value, source] = NOTIFICATION_ROUTES[terminal];
  return source.startsWith("fallback") ? undetermined(value, source) : inferred(value, source);
}

function detectMosh(environment: Environment, searchAncestors: boolean): SytuiDetection<boolean> {
  const variable = firstSet(environment, MOSH_VARIABLES);
  if (variable !== undefined) return declared(true, variable);
  if (searchAncestors && runsUnderMoshServer()) return inferred(true, "parent process mosh-server");
  return inferred(false, "no MOSH_* variable or mosh-server parent");
}

/**
 * Detect the terminal environment from variables and, when given, the probe evidence of the running
 * app. Given `environment`, it reads only its arguments. `useEnvironment()` is this with the app's own evidence.
 */
export function detectEnvironment(options: DetectEnvironmentOptions = {}): SytuiEnvironment {
  const environment = options.environment ?? processEnvironment();
  const capabilities = options.capabilities;
  const sshVariable = firstSet(environment, SSH_VARIABLES);
  const ssh =
    sshVariable === undefined
      ? inferred(false, "no SSH_TTY, SSH_CONNECTION or SSH_CLIENT")
      : sshVariable === "SSH_TTY"
        ? declared(true, sshVariable)
        : inferred(true, sshVariable);
  // A mosh session is started over SSH and inherits its variables, so only then is the
  // process tree searched, and only for the process's own environment.
  const mosh = detectMosh(environment, ssh.value && options.environment === undefined);
  const multiplexer = detectMultiplexer(environment);
  const carried = ssh.value || multiplexer.value === "tmux" || multiplexer.value === "screen";
  const replies =
    options.replies ?? (capabilities === undefined ? null : terminalReplies(capabilities));
  const answered =
    replies === null || replies.version === null ? undefined : terminalFromVersion(replies.version);
  const terminal =
    answered === undefined
      ? detectTerminal(environment, carried)
      : observed(answered, "version reply");
  return Object.freeze({
    ssh,
    mosh,
    multiplexer,
    terminal,
    graphics: detectGraphics(
      environment,
      terminal.value,
      multiplexer.value,
      mosh.value,
      ssh.value,
      capabilities,
    ),
    ...(replies?.keyboardProtocol
      ? {
          keyboardProtocol: observed("kitty" as const, "keyboard reply"),
          superKey: observed("unbound-only" as const, "keyboard reply"),
        }
      : detectKeyboard(terminal.value, multiplexer.value, mosh.value)),
    clipboard: detectClipboard(terminal.value, mosh.value, capabilities),
    notifications: detectNotifications(terminal.value, mosh.value),
    evidence: Object.freeze({
      variables: Object.freeze(
        Object.fromEntries(
          REPORTED_VARIABLES.flatMap((name) => {
            const value = environment[name];
            return value === undefined || value === "" ? [] : [[name, value]];
          }),
        ),
      ),
      replies,
    }),
  });
}

/**
 * A reader that returns the same object while the value it reads is unchanged, so a component
 * reading it at every render keeps a stable value.
 */
export function stableReader<Value>(read: () => Value): () => Value {
  let last: { readonly key: string; readonly value: Value } | null = null;
  return () => {
    const value = read();
    const key = JSON.stringify(value);
    if (last?.key !== key) last = { key, value };
    return last.value;
  };
}
