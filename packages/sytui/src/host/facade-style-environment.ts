import {
  selectPlatformProfile,
  type ConptyBuildConfiguration,
  type PlatformModeCapabilities,
  type PlatformMouseCapturePolicy,
  type PlatformProfileSelection,
  type PlatformRouteHint,
  type TerminalDimensions,
} from "./platform-adapter.ts";
import { capabilityRouteMatches } from "./platform-selection.ts";
import { type StyleEnvironment } from "../core/style-types.ts";
import type { NativeSessionHandle, NativeTerminalObservation } from "./native-public-types.ts";
import { isLoadedNativeSession } from "./native-session-runtime-private.ts";
import { configuredViewportMatchesTerminal } from "./terminal-dimensions-trust.ts";
import { TerminalAppError } from "./app-error.ts";
import { unreachable } from "../runtime/unreachable.ts";
import { processEnvironment } from "../env/env.ts";
import {
  environmentPreferences,
  localeShowsUnicode,
  systemPreferences,
  type Preferences,
} from "../env/preferences.ts";

export type NativeSshColorWitness = Readonly<{
  readonly session: Pick<
    NativeSessionHandle,
    "terminalObservation" | "nativeVectorGraphicsEvidence"
  >;
  readonly route: string;
  readonly routeGeneration: string;
  readonly epoch: string;
}>;

export interface TerminalAppHostEnvironment {
  readonly capabilities?: PlatformModeCapabilities;
  /** The terminal opens OSC 8 hyperlinks (no other capability is implied). */
  readonly hyperlinks?: boolean;
  /** The terminal draws Kitty text sizing (OSC 66); no other capability is implied. */
  readonly textSizing?: boolean;
  /** Immutable facts captured by a native terminal owner before rendering. */
  readonly nativeObservation?: NativeTerminalObservation;
  readonly dimensions?: TerminalDimensions;
  /** Optional color capability declaration from COLORTERM. */
  readonly colorTerm?: string;
  readonly conptyBuild?: ConptyBuildConfiguration;
  readonly inputIsTTY?: boolean;
  readonly platform?: string;
  readonly noColor?: boolean;
  readonly outputIsTTY?: boolean;
  readonly rawModeAvailable?: boolean;
  readonly remote?: boolean;
  /** `false`: another terminal than the process's own, which its variables do not describe. */
  readonly processTerminal?: boolean;
  readonly route?: PlatformRouteHint;
  readonly term?: string;
}

export interface StyleEnvironmentOptions {
  readonly environment?: TerminalAppHostEnvironment;
  readonly styleEnvironment?: StyleEnvironment;
  readonly mouseCapture?: PlatformMouseCapturePolicy;
}

export function resolveStyleEnvironment(
  options: StyleEnvironmentOptions,
  witness?: NativeSshColorWitness,
): Readonly<StyleEnvironment> {
  const hostEnvironment = options.environment ?? {};
  const outputIsTTY = hostEnvironment.outputIsTTY ?? false;
  // An explicit app or user setting outranks NO_COLOR; the terminal's own limits still apply.
  const explicit = options.styleEnvironment;
  const colorRequested =
    explicit?.noColor === false ||
    (explicit?.colorDepth !== undefined && explicit.colorDepth !== "monochrome");
  const selection = selectPlatformProfile({
    ...hostEnvironment,
    ...(options.mouseCapture === undefined ? {} : { mouseCapture: options.mouseCapture }),
  });
  const {
    nativeObservation,
    physicalColorDepth,
    conservativeAscii,
    conservativeNoColor,
    noColorAbsolute,
    reportedScheme,
  } = resolveColorEnvironment(hostEnvironment, outputIsTTY, selection, colorRequested, witness);
  const ownTerminal = hostEnvironment.processTerminal !== false;
  const preferred: Preferences = {
    ...(reportedScheme === null ? {} : { colorScheme: reportedScheme }),
    ...(ownTerminal
      ? {
          ...systemPreferences(),
          ...environmentPreferences(processEnvironment(), invalidPreference),
        }
      : {}),
  };
  const defaults: StyleEnvironment = Object.freeze({
    ascii: conservativeAscii,
    colorDepth: conservativeNoColor ? "monochrome" : physicalColorDepth,
    mouse: selection.modes.mouse,
    noColor: conservativeNoColor,
    ...preferred,
  });
  if (explicit !== undefined)
    validateStyleOverride(
      explicit,
      defaults,
      selection.modes.mouse,
      nativeObservation !== undefined,
      noColorAbsolute,
    );
  const merged = {
    ...defaults,
    // Only a default: an app that knows its terminal better may still ask for Unicode.
    ...(ownTerminal && outputIsTTY && !localeShowsUnicode(processEnvironment())
      ? { ascii: true }
      : {}),
    ...explicit,
    colorDepth: minColorDepth(
      explicit?.colorDepth ?? defaults.colorDepth ?? "monochrome",
      physicalColorDepth,
    ),
  };
  if (noColorAbsolute || merged.noColor === true || merged.colorDepth === "monochrome") {
    merged.noColor = true;
    merged.colorDepth = "monochrome";
  }
  return Object.freeze(merged);
}

function resolveColorEnvironment(
  hostEnvironment: TerminalAppHostEnvironment,
  outputIsTTY: boolean,
  selection: PlatformProfileSelection,
  colorRequested: boolean,
  witness?: NativeSshColorWitness,
): Readonly<{
  readonly nativeObservation: NativeTerminalObservation | undefined;
  readonly physicalColorDepth: NonNullable<StyleEnvironment["colorDepth"]>;
  readonly conservativeAscii: boolean;
  readonly conservativeNoColor: boolean;
  readonly noColorAbsolute: boolean;
  readonly reportedScheme: "dark" | "light" | null;
}> {
  const nativeObservation = hostEnvironment.nativeObservation;
  const nativePhysical = nativeObservationIsTrusted(
    nativeObservation,
    hostEnvironment,
    selection,
    witness,
  );
  const nativePhysicalOutput = nativePhysical && nativeObservation?.outputIsTerminal === true;
  const nativeHeadless =
    nativeObservation?.headless === true || (nativeObservation !== undefined && !nativePhysical);
  const noColorAbsolute = hostEnvironment.noColor === true && !colorRequested;
  const routeMatchedCapabilities =
    capabilityRouteMatches(hostEnvironment.capabilities?.route, selection.route) &&
    selection.route !== "ssh";
  const observedColorDepth = nativePhysical
    ? trustedColorDepth(nativeObservation)
    : nativeHeadless
      ? undefined
      : routeMatchedCapabilities
        ? colorDepthValue(hostEnvironment.capabilities?.colorDepth)
        : undefined;
  const routeColorDepth =
    nativeHeadless || (selection.kind === "plain" && !nativePhysicalOutput)
      ? "monochrome"
      : termColorDepth(hostEnvironment.colorTerm, hostEnvironment.term);
  const physicalColorDepth = observedColorDepth ?? routeColorDepth;
  const conservativeAscii =
    (!outputIsTTY && !nativePhysicalOutput) ||
    (hostEnvironment.term === "dumb" && !nativePhysicalOutput) ||
    (selection.kind === "plain" && !nativePhysicalOutput) ||
    physicalColorDepth === "monochrome";
  const conservativeNoColor = noColorAbsolute || conservativeAscii;
  return Object.freeze({
    nativeObservation,
    physicalColorDepth,
    conservativeAscii,
    conservativeNoColor,
    noColorAbsolute,
    reportedScheme: nativePhysicalOutput ? (nativeObservation?.colorScheme ?? null) : null,
  });
}

function trustedColorDepth(
  observation: NativeTerminalObservation | undefined,
): NonNullable<StyleEnvironment["colorDepth"]> {
  if (observation?.outputIsTerminal !== true) return "monochrome";
  return observation.colorDepth ?? "monochrome";
}

function nativeObservationIsTrusted(
  observation: NativeTerminalObservation | undefined,
  environment: TerminalAppHostEnvironment,
  selection: PlatformProfileSelection,
  witness?: NativeSshColorWitness,
): boolean {
  if (
    observation === undefined ||
    observation.headless ||
    environment.remote === true ||
    (selection.route === "ssh" &&
      (selection.kind !== "posix-tty" ||
        !observation.inputIsTerminal ||
        !observation.outputIsTerminal ||
        !nativeSshColorProofMatches(observation, witness)))
  ) {
    return false;
  }
  const expectedRoute = environment.platform === "win32" ? "windows" : "posix";
  return (
    (environment.platform === undefined || observation.route === expectedRoute) &&
    configuredViewportMatchesTerminal(environment.dimensions, observation)
  );
}

function nativeSshColorProofMatches(
  observation: NativeTerminalObservation,
  witness: NativeSshColorWitness | undefined,
): boolean {
  if (
    witness === undefined ||
    !isLoadedNativeSession(witness.session) ||
    observation.hostRoute !== witness.route ||
    observation.hostRouteGeneration !== witness.routeGeneration ||
    observation.hostRouteEpoch !== witness.epoch
  )
    return false;
  try {
    const current = witness.session.terminalObservation?.call(witness.session);
    const graphics = witness.session.nativeVectorGraphicsEvidence?.call(witness.session);
    const after = witness.session.terminalObservation?.call(witness.session);
    if (current === null || current === undefined || after === null || after === undefined)
      return false;
    const fields = [
      "route",
      "columns",
      "rows",
      "colorDepth",
      "inputIsTerminal",
      "outputIsTerminal",
      "headless",
      "hostRoute",
      "hostRouteGeneration",
      "hostRouteEpoch",
      "nativeSessionGeneration",
      "nativeRouteGeneration",
      "resizeGeneration",
    ] as const;
    if (
      !fields.every(
        (field) => current[field] === observation[field] && after[field] === observation[field],
      )
    )
      return false;
    // Graphics evidence exists only for graphics-capable terminals; when present it must agree.
    return (
      graphics === null ||
      graphics === undefined ||
      (graphics.route === witness.route &&
        graphics.routeGeneration === witness.routeGeneration &&
        graphics.epoch === witness.epoch &&
        graphics.nativeSessionGeneration === observation.nativeSessionGeneration &&
        graphics.nativeRouteGeneration === observation.nativeRouteGeneration &&
        graphics.resizeGeneration === observation.resizeGeneration)
    );
  } catch {
    // Unreadable graphics evidence cannot match the witness; fail closed.
    return false;
  }
}

function termColorDepth(
  colorTerm: string | undefined,
  term: string | undefined,
): "monochrome" | "ansi16" | "ansi256" | "truecolor" {
  const normalizedTerm = term?.trim().toLowerCase() ?? "";
  if (
    normalizedTerm.length === 0 ||
    normalizedTerm === "dumb" ||
    normalizedTerm === "truecolor" ||
    normalizedTerm === "24bit" ||
    normalizedTerm === "unknown"
  ) {
    return "monochrome";
  }
  const normalizedColorTerm = colorTerm?.trim().toLowerCase() ?? "";
  if (normalizedColorTerm === "truecolor" || normalizedColorTerm === "24bit") {
    return "truecolor";
  }
  if (normalizedTerm.includes("256color")) return "ansi256";
  return "ansi16";
}

function minColorDepth(
  requested: NonNullable<StyleEnvironment["colorDepth"]>,
  physical: NonNullable<StyleEnvironment["colorDepth"]>,
): NonNullable<StyleEnvironment["colorDepth"]> {
  return colorDepthRank(requested) <= colorDepthRank(physical) ? requested : physical;
}

function colorDepthRank(depth: NonNullable<StyleEnvironment["colorDepth"]>): number {
  switch (depth) {
    case "monochrome":
      return 0;
    case "ansi16":
      return 1;
    case "ansi256":
      return 2;
    case "truecolor":
      return 3;
    default:
      return unreachable(depth);
  }
}

function colorDepthValue(value: unknown): StyleEnvironment["colorDepth"] {
  return value === "monochrome" ||
    value === "ansi16" ||
    value === "ansi256" ||
    value === "truecolor"
    ? value
    : undefined;
}

function validateStyleOverride(
  override: StyleEnvironment,
  defaults: StyleEnvironment,
  mouseCapability: boolean,
  hasNativeObservation: boolean,
  noColorAbsolute: boolean,
): void {
  if (
    override.noColor === false &&
    defaults.noColor === true &&
    (!hasNativeObservation || noColorAbsolute)
  ) {
    throw incoherentStyleOverride("noColor=false cannot override a no-color terminal");
  }
  if (
    override.colorDepth !== undefined &&
    defaults.noColor === true &&
    (!hasNativeObservation || noColorAbsolute)
  ) {
    if (override.colorDepth !== "monochrome") {
      throw incoherentStyleOverride("a color depth cannot override a no-color terminal");
    }
  }
  if (
    override.noColor === true &&
    override.colorDepth !== undefined &&
    override.colorDepth !== "monochrome"
  ) {
    throw incoherentStyleOverride("noColor=true requires a monochrome color depth");
  }
  if (override.noColor === false && override.colorDepth === "monochrome") {
    throw incoherentStyleOverride("noColor=false cannot use a monochrome color depth");
  }
  if (override.mouse !== undefined && override.mouse !== mouseCapability) {
    throw incoherentStyleOverride(
      mouseCapability
        ? "mouse=false cannot override negotiated terminal mouse capture"
        : "mouse=true requires negotiated terminal mouse capture",
    );
  }
  if (override.ascii === false && defaults.ascii === true) {
    throw incoherentStyleOverride("ascii=false cannot override a conservative ASCII terminal");
  }
}

function invalidPreference(name: string, expected: string): TerminalAppError {
  return new TerminalAppError(
    "SYTUI_APP_INVALID_STATE",
    expected,
    `${name}: ${expected}`,
    "correct or unset this environment variable",
  );
}

function incoherentStyleOverride(received: string): TerminalAppError {
  return new TerminalAppError(
    "SYTUI_APP_INVALID_STATE",
    "style overrides coherent with the owning terminal environment",
    received,
    "remove the conflicting style override or provide matching terminal evidence",
  );
}
