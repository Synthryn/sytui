import {
  createTerminalApp as createCoreTerminalApp,
  runTerminalApp as runCoreTerminalApp,
  type TerminalApp,
  type TerminalAppOptions,
  type TerminalAppRunReceipt,
} from "./app.ts";
import {
  createTerminalAppFacade,
  type TerminalAppFacade,
  type TerminalAppFacadeOptions,
} from "./facade.ts";
import type { TerminalAppHostEnvironment } from "./facade-style-environment.ts";
import { leadsToProcessTerminal, onProcessTerminal } from "./process-terminal.ts";
import {
  assembleNodeTerminalApp,
  type NodeTerminalApp,
  type NodeTerminalAppFactoryOptions,
  type NodeTerminalEnvironment,
  type TerminalAppFactoryOptions,
} from "./terminal-assembly.ts";
import type { StdioInputStream, StdioOutputStream } from "./stdio.ts";
import { release } from "node:os";
import { readEnvironmentValue } from "../env/env.ts";
import { streamIsTTY } from "./stdio-utils.ts";
import {
  parseTerminalDimensions,
  type PlatformModeCapabilities,
  type PlatformRouteHint,
} from "./platform-adapter.ts";
import {
  isFacadeOptions,
  rejectUnsupportedNodeScreenMode,
  resolveNodeTerminalOwnership,
  validateFactoryOptions,
  validateScreenConfiguration,
} from "./terminal-assembly-validation.ts";
import { isRecord, isCanonicalUint64 } from "../runtime/guards.ts";
import { isPlatformRouteHint } from "./platform-selection.ts";

const MAX_NATIVE_OBSERVATION_FIELD_BYTES = 128;
const NATIVE_OBSERVATION_ENCODER = new TextEncoder();

export type {
  NodeTerminalApp,
  NodeTerminalAppAdvancedAssembly,
  NodeTerminalAppFactoryOptions,
  NodeTerminalEnvironment,
  NodeTerminalOutputOwnership,
  TerminalAppFactoryOptions,
} from "./terminal-assembly.ts";

/**
 * Create a source-backed terminal app. Low-level TerminalApp options remain
 * accepted for compatibility; new application code should provide `source`,
 * `renderRoot`, and the explicit session witness.
 */
export function createTerminalApp<State, Root>(
  options: TerminalAppFactoryOptions<State, Root>,
): TerminalAppFacade<State, Root>;
export function createTerminalApp(options: TerminalAppOptions): TerminalApp;
export function createTerminalApp(
  options: TerminalAppOptions | TerminalAppFactoryOptions<unknown, unknown>,
): TerminalApp | TerminalAppFacade<unknown, unknown> {
  if (isFacadeOptions(options)) {
    return createFacadeApp(options, resolveFacadeEnvironment(options));
  }
  return createCoreTerminalApp(options);
}

/** Run a source-backed terminal app to its bounded terminal receipt. */
export function runTerminalApp<State, Root>(
  options: TerminalAppFactoryOptions<State, Root>,
): Promise<TerminalAppRunReceipt>;
export function runTerminalApp(options: TerminalAppOptions): Promise<TerminalAppRunReceipt>;
export function runTerminalApp(
  options: TerminalAppOptions | TerminalAppFactoryOptions<unknown, unknown>,
): Promise<TerminalAppRunReceipt> {
  if (isFacadeOptions(options)) {
    return createFacadeApp(options, resolveFacadeEnvironment(options)).run();
  }
  return runCoreTerminalApp(options);
}

/** Assemble and mount a source-backed app on the standard Node terminal path. */
export function createNodeTerminalApp<State, Root>(
  options: NodeTerminalAppFactoryOptions<State, Root>,
): NodeTerminalApp<State, Root> {
  validateScreenConfiguration(options.screenMode, options.footerHeight, options.externalOutputMode);
  const terminalOwnership = resolveNodeTerminalOwnership(options.terminalOwnership);
  rejectUnsupportedNodeScreenMode(options, terminalOwnership);
  const input = options.input ?? process.stdin;
  const output = options.output ?? process.stdout;
  const environment = resolveNodeEnvironment(options, input, output);
  return assembleNodeTerminalApp(
    options,
    (appOptions) => createFacadeApp(appOptions, environment),
    environment,
    terminalOwnership,
    input,
    output,
  );
}

/** Mount and run a standard Node terminal app until EOF or unavailability. */
export async function runNodeTerminalApp<State, Root>(
  options: NodeTerminalAppFactoryOptions<State, Root>,
): Promise<TerminalAppRunReceipt> {
  return createNodeTerminalApp(options).app.run();
}

function createFacadeApp<State, Root>(
  options: TerminalAppFactoryOptions<State, Root>,
  environment: TerminalAppHostEnvironment,
): TerminalAppFacade<State, Root> {
  return createTerminalAppFacade(
    validateFactoryOptions({
      ...options,
      environment,
    }),
  );
}

function resolveFacadeEnvironment<State, Root>(
  options: TerminalAppFacadeOptions<State, Root>,
): TerminalAppHostEnvironment {
  return resolveHostEnvironment(options.environment, process.stdin, process.stdout, true);
}

function resolveNodeEnvironment<State, Root>(
  options: NodeTerminalAppFactoryOptions<State, Root>,
  input: StdioInputStream,
  output: StdioOutputStream,
): NodeTerminalEnvironment {
  const remote = resolveRemote(
    options.remote,
    options.environment?.remote,
    hasCustomStreams(input, output),
  );
  const hostEnvironment = resolveHostEnvironment(options.environment, input, output, !remote);
  const ownTerminal = onProcessTerminal({
    input,
    output,
    remote: options.remote,
    environment: options.environment,
  });
  const inputSupportsRawMode = hasRawMode(input);
  const requestedRawMode: unknown = options.environment?.rawModeAvailable;
  const route = hostEnvironment.route;
  const inputIsTTY = hostEnvironment.inputIsTTY ?? false;
  const outputIsTTY = hostEnvironment.outputIsTTY ?? false;
  const mouseCapture = options.mouseCapture ?? options.environment?.mouseCapture;
  const resizeSource = options.resizeSource ?? options.environment?.resizeSource;
  const dimensions =
    parseTerminalDimensions(options.dimensions) ??
    parseTerminalDimensions(options.environment?.dimensions);
  return Object.freeze({
    ...conptyBuildHint(options.environment?.conptyBuild, remote),
    ...(dimensions === null ? {} : { dimensions }),
    ...(hostEnvironment.colorTerm === undefined ? {} : { colorTerm: hostEnvironment.colorTerm }),
    inputIsTTY,
    ...(hostEnvironment.noColor === undefined ? {} : { noColor: hostEnvironment.noColor }),
    outputIsTTY,
    platform: options.environment?.platform ?? process.platform,
    // An injected hint can only narrow the stream's real capability. Treating
    // an explicit `true` as proof without a setter would make the session claim
    // a raw-mode lease that the Node stream cannot restore.
    // Untyped callers may pass any value: only `true` or nothing keeps the stream's capability.
    rawModeAvailable:
      (requestedRawMode === undefined || requestedRawMode === true) && inputSupportsRawMode,
    remote,
    ...(ownTerminal ? {} : { processTerminal: false }),
    ...(resizeSource === undefined ? {} : { resizeSource }),
    ...(hostEnvironment.capabilities === undefined
      ? {}
      : { capabilities: hostEnvironment.capabilities }),
    ...(hostEnvironment.hyperlinks === true ? { hyperlinks: true } : {}),
    ...(hostEnvironment.textSizing === true ? { textSizing: true } : {}),
    ...(hostEnvironment.nativeObservation === undefined
      ? {}
      : { nativeObservation: hostEnvironment.nativeObservation }),
    ...(mouseCapture === undefined ? {} : { mouseCapture }),
    ...(hostEnvironment.term === undefined ? {} : { term: hostEnvironment.term }),
    ...(route === undefined ? {} : { route }),
  });
}

/** The `hyperlinks` and `textSizing` declarations carried into the host environment; only `true` means anything. */
function hyperlinkHint(
  environment:
    | Readonly<{ readonly hyperlinks?: unknown; readonly textSizing?: unknown }>
    | undefined,
): Readonly<{ hyperlinks?: true; textSizing?: true }> {
  return {
    ...(environment?.hyperlinks === true ? { hyperlinks: true } : {}),
    ...(environment?.textSizing === true ? { textSizing: true } : {}),
  };
}

function hasRawMode(input: StdioInputStream): boolean {
  try {
    return typeof input.setRawMode === "function";
  } catch {
    // A throwing getter on a hostile stream means raw mode is unavailable.
    return false;
  }
}

function hasCustomStreams(input: StdioInputStream, output: StdioOutputStream): boolean {
  if (input === process.stdin && output === process.stdout) return false;
  return !leadsToProcessTerminal(input) || !leadsToProcessTerminal(output);
}

function resolveRemote(option: unknown, environment: unknown, customStreams: boolean): boolean {
  if (!isOptionalBoolean(option) || !isOptionalBoolean(environment)) {
    throw new TypeError("remote must be a boolean");
  }
  return option ?? environment ?? customStreams;
}

function resolveHostEnvironment(
  environment:
    | (TerminalAppHostEnvironment &
        Readonly<{
          readonly capabilities?: PlatformModeCapabilities;
          readonly route?: PlatformRouteHint;
        }>)
    | undefined,
  input: StdioInputStream,
  output: StdioOutputStream,
  allowAmbientEnvironment: boolean,
): TerminalAppHostEnvironment &
  Readonly<{
    readonly capabilities?: PlatformModeCapabilities;
    readonly route?: PlatformRouteHint;
  }> {
  const ambient: Readonly<{
    readonly noColor: boolean;
    readonly colorTerm?: string;
    readonly route?: PlatformRouteHint;
    readonly term?: string;
  }> = allowAmbientEnvironment ? readAmbientEnvironment() : { noColor: false };
  try {
    const configuredInputIsTTY = environment?.inputIsTTY;
    const configuredNoColor = environment?.noColor;
    const configuredOutputIsTTY = environment?.outputIsTTY;
    const configuredRoute = environment?.route;
    const configuredColorTerm = environment?.colorTerm;
    const configuredTerm = environment?.term;
    const configuredDimensions = environment?.dimensions;
    const configuredRemote = environment?.remote;
    const configuredNativeObservation = environment?.nativeObservation;
    const dimensions = parseTerminalDimensions(configuredDimensions);
    if (
      !isValidHostEnvironmentConfiguration(
        configuredInputIsTTY,
        configuredNoColor,
        configuredOutputIsTTY,
        configuredRoute,
        configuredColorTerm,
        configuredTerm,
        configuredDimensions,
        configuredRemote,
        configuredNativeObservation,
      )
    ) {
      return conservativeHostEnvironment(ambient);
    }
    return Object.freeze({
      inputIsTTY: configuredInputIsTTY ?? streamIsTTY(input),
      noColor: configuredNoColor ?? ambient.noColor,
      outputIsTTY: configuredOutputIsTTY ?? streamIsTTY(output),
      ...(configuredColorTerm === undefined && ambient.colorTerm === undefined
        ? {}
        : { colorTerm: configuredColorTerm ?? ambient.colorTerm }),
      ...((configuredRoute ?? ambient.route) === undefined
        ? {}
        : { route: configuredRoute ?? ambient.route }),
      ...(environment?.capabilities === undefined
        ? {}
        : { capabilities: environment.capabilities }),
      ...hyperlinkHint(environment),
      ...(dimensions === null ? {} : { dimensions }),
      ...(configuredNativeObservation === undefined
        ? {}
        : { nativeObservation: configuredNativeObservation }),
      ...(configuredRemote === undefined ? {} : { remote: configuredRemote }),
      ...(configuredTerm === undefined && ambient.term === undefined
        ? {}
        : { term: configuredTerm ?? ambient.term }),
    });
  } catch {
    // Unreadable environment options fall back to the conservative environment.
    return conservativeHostEnvironment(ambient);
  }
}

function isValidHostEnvironmentConfiguration(
  inputIsTTY: unknown,
  noColor: unknown,
  outputIsTTY: unknown,
  route: unknown,
  colorTerm: unknown,
  term: unknown,
  dimensions: unknown,
  remote: unknown,
  nativeObservation: unknown,
): boolean {
  return (
    isOptionalBoolean(inputIsTTY) &&
    isOptionalBoolean(noColor) &&
    isOptionalBoolean(outputIsTTY) &&
    (route === undefined || isPlatformRouteHint(route)) &&
    (colorTerm === undefined || (typeof colorTerm === "string" && colorTerm.length > 0)) &&
    (term === undefined || (typeof term === "string" && term.length > 0)) &&
    (dimensions === undefined || parseTerminalDimensions(dimensions) !== null) &&
    isOptionalBoolean(remote) &&
    (nativeObservation === undefined || isNativeTerminalObservation(nativeObservation))
  );
}

function isNativeTerminalObservation(value: unknown): boolean {
  if (!isRecord(value)) return false;
  const observation = value;
  const columns = observation.columns;
  const rows = observation.rows;
  const colorDepth = observation.colorDepth;
  const hostRoute = observation.hostRoute;
  const hostRouteGeneration = observation.hostRouteGeneration;
  const hostRouteEpoch = observation.hostRouteEpoch;
  return (
    typeof observation.route === "string" &&
    typeof columns === "number" &&
    Number.isSafeInteger(columns) &&
    columns >= 0 &&
    typeof rows === "number" &&
    Number.isSafeInteger(rows) &&
    rows >= 0 &&
    (colorDepth === null ||
      colorDepth === "monochrome" ||
      colorDepth === "ansi16" ||
      colorDepth === "ansi256" ||
      colorDepth === "truecolor") &&
    typeof observation.inputIsTerminal === "boolean" &&
    typeof observation.outputIsTerminal === "boolean" &&
    typeof observation.headless === "boolean" &&
    ((hostRoute === null && hostRouteGeneration === null && hostRouteEpoch === null) ||
      (isNativeObservationField(hostRoute) &&
        isNativeObservationField(hostRouteGeneration) &&
        isNativeObservationField(hostRouteEpoch))) &&
    isCanonicalUint64(observation.nativeSessionGeneration) &&
    isNativeObservationField(observation.nativeRouteGeneration) &&
    isCanonicalUint64(observation.resizeGeneration)
  );
}

function isNativeObservationField(value: unknown): value is string {
  if (
    typeof value !== "string" ||
    value.length === 0 ||
    NATIVE_OBSERVATION_ENCODER.encode(value).byteLength > MAX_NATIVE_OBSERVATION_FIELD_BYTES
  ) {
    return false;
  }
  for (const character of value) {
    const code = character.codePointAt(0);
    if (code === undefined || code <= 0x1f || code === 0x7f) return false;
  }
  return true;
}

function conservativeHostEnvironment(
  ambient: Readonly<{
    readonly noColor: boolean;
    readonly colorTerm?: string;
    readonly route?: PlatformRouteHint;
    readonly term?: string;
  }>,
): TerminalAppHostEnvironment {
  return Object.freeze({
    inputIsTTY: false,
    noColor: ambient.noColor,
    outputIsTTY: false,
    ...(ambient.colorTerm === undefined ? {} : { colorTerm: ambient.colorTerm }),
    ...(ambient.route === undefined ? {} : { route: ambient.route }),
    ...(ambient.term === undefined ? {} : { term: ambient.term }),
  });
}

function isOptionalBoolean(value: unknown): value is boolean | undefined {
  return value === undefined || typeof value === "boolean";
}

/** The caller's ConPTY build, else this machine's when it is a local Windows one. Node reports the
 * version as `major.minor.build`. */
function conptyBuildHint(
  declared: TerminalAppHostEnvironment["conptyBuild"],
  remote: boolean,
): Pick<TerminalAppHostEnvironment, "conptyBuild"> {
  if (declared !== undefined) return { conptyBuild: declared };
  if (remote || process.platform !== "win32") return {};
  const parts = /^(\d{1,5})\.(\d{1,5})\.(\d{1,9})$/u.exec(release());
  if (parts === null) return {};
  return {
    conptyBuild: Object.freeze({
      major: Number(parts[1]),
      minor: Number(parts[2]),
      build: Number(parts[3]),
    }),
  };
}

function readAmbientEnvironment(): Readonly<{
  readonly noColor: boolean;
  readonly colorTerm?: string;
  readonly route?: PlatformRouteHint;
  readonly term?: string;
}> {
  const noColorValue = readEnvironmentValue("NO_COLOR");
  let colorTerm = readEnvironmentValue("COLORTERM");
  let term = readEnvironmentValue("TERM");
  // A Windows console sets no TERM. Every build with a ConPTY takes these sequences and 24-bit
  // colour. A shell that sets TERM itself keeps its own answer.
  if (process.platform === "win32" && (typeof term !== "string" || term.length === 0)) {
    term = "xterm-256color";
    if (typeof colorTerm !== "string" || colorTerm.length === 0) colorTerm = "truecolor";
  }
  const route = readAmbientRoute();
  return Object.freeze({
    noColor: typeof noColorValue === "string" && noColorValue.length > 0,
    ...(typeof colorTerm === "string" && colorTerm.length > 0 ? { colorTerm } : {}),
    ...(route === undefined ? {} : { route }),
    ...(typeof term === "string" ? { term } : {}),
  });
}

function readAmbientRoute(): PlatformRouteHint | undefined {
  if (hasAmbientValue("TMUX")) return "tmux";
  if (hasAmbientValue("ZELLIJ")) return "zellij";
  if (hasAmbientValue("STY")) return "screen";
  // SSH_TTY is present only for an allocated remote PTY. SSH_CONNECTION alone
  // also appears in non-interactive sessions and must not upgrade a pipe.
  if (hasAmbientValue("SSH_TTY")) return "ssh";
  return undefined;
}

function hasAmbientValue(key: "SSH_TTY" | "STY" | "TMUX" | "ZELLIJ"): boolean {
  const value = readEnvironmentValue(key);
  return typeof value === "string" && value.length > 0;
}
