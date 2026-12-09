import { validateContractValue } from "../spec/index.ts";

import { TerminalAppError } from "./app-error.ts";
import { CapabilityLedger } from "./capability.ts";
import { InputInteractionHost } from "./interaction-host.ts";
import { ModeLeaseManager } from "./mode-lease.ts";
import { NodeTerminalHost } from "./host-node.ts";
import {
  isEncoderProfileCompatibleWithSelection,
  isPosixProfileSelectionConsistent,
  type PlatformAdapter,
  type PlatformProfileSelection,
} from "./platform-adapter.ts";
import { ProbeBroker } from "./probe.ts";
import { SerializedWriter } from "./writer.ts";
import {
  normalizeTerminalResourceProfile,
  type TerminalResourceProfile,
} from "./resource-profile.ts";
import { TerminalSession } from "./session.ts";
import type {
  NodeTerminalAppAdvancedAssembly,
  NodeTerminalAppFactoryOptions,
  NodeTerminalOutputOwnership,
  TerminalAppFactoryOptions,
} from "./terminal-assembly.ts";
import type { PlatformEncoderProfile } from "./platform-profile.ts";
import { resolveScreenOptions } from "./screen.ts";
import { isRecord } from "../runtime/guards.ts";
import { hasControlCharacter } from "../runtime/text.ts";

const STANDALONE_ASSEMBLY_OPTION_KEYS = Object.freeze([
  "adapter",
  "capabilities",
  "handle",
  "host",
  "initialModes",
  "parser",
  "platformSelection",
  "probes",
  "route",
  "routeConfiguration",
  "routeGeneration",
  "session",
  "stdio",
  "writer",
] as const);

const ADVANCED_MIXED_OPTION_KEYS = Object.freeze([
  ...STANDALONE_ASSEMBLY_OPTION_KEYS,
  "clock",
  "dimensions",
  "environment",
  "input",
  "inputOwnership",
  "mouseCapture",
  "jobControl",
  "jobControlSource",
  "jobControlResume",
  "jobControlSuspended",
  "jobControlStop",
  "output",
  "profile",
  "parserLimits",
  "rawMode",
  "resizeSource",
  "signalSource",
  "surfaceId",
  "screenMode",
  "footerHeight",
  "externalOutputMode",
  "remote",
  "teardown",
  "terminalOwnership",
] as const);

export function rejectStandaloneAssemblyOverrides<State, Root>(
  options: NodeTerminalAppFactoryOptions<State, Root>,
): void {
  const supplied = STANDALONE_ASSEMBLY_OPTION_KEYS.filter((key) => definedOption(options, key));
  if (supplied.length === 0) return;
  throw factoryError(
    "one complete advanced terminal assembly",
    `standalone low-level overrides: ${supplied.join(", ")}`,
  );
}

export function validateAdvancedAssembly<State, Root>(
  options: NodeTerminalAppFactoryOptions<State, Root>,
  advanced: NodeTerminalAppAdvancedAssembly,
): void {
  const mixed = ADVANCED_MIXED_OPTION_KEYS.filter((key) => definedOption(options, key));
  if (mixed.length > 0) {
    throw factoryError(
      "advanced terminal assembly without standalone overrides",
      `mixed advanced and standalone overrides: ${mixed.join(", ")}`,
    );
  }
  if (!isAdvancedAssemblyShape(advanced)) {
    throw factoryError("a complete advanced terminal assembly", "invalid assembly primitives");
  }
  if (
    !(advanced.capabilities instanceof CapabilityLedger) ||
    !(advanced.probes instanceof ProbeBroker) ||
    !(advanced.session instanceof TerminalSession) ||
    !(advanced.writer instanceof SerializedWriter)
  ) {
    throw factoryError("a complete advanced terminal assembly", "invalid assembly primitives");
  }
  if (advanced.session.writer !== advanced.writer) {
    throw factoryError(
      "an advanced writer owned by the supplied session",
      "advanced session and writer identity mismatch",
    );
  }
  if (advanced.probes.ledger !== advanced.capabilities) {
    throw factoryError(
      "an advanced probe broker owned by the supplied capability ledger",
      "advanced probe broker and capability ledger identity mismatch",
    );
  }
  validateEncoderProfile(advanced.selection.profile);
  validateProfileForSelection(advanced.profile, advanced.selection);
  validateAdvancedSelection(advanced);
  if (
    advanced.adapter.kind !== advanced.selection.kind ||
    advanced.selection.adapter.kind !== advanced.adapter.kind ||
    advanced.selection.adapter !== advanced.adapter
  ) {
    throw factoryError(
      "an adapter and platform selection for the same route kind",
      "mismatched advanced adapter and selection",
    );
  }
  let accepted: ReturnType<PlatformAdapter["validate"]>;
  try {
    accepted = advanced.adapter.validate(advanced.routeConfiguration);
  } catch (cause: unknown) {
    throw factoryError(
      "a route accepted by the advanced adapter",
      cause instanceof Error ? cause.message : "adapter validation failed",
    );
  }
  if (accepted.outcome === "refused") {
    throw factoryError("a route accepted by the advanced adapter", accepted.error.code);
  }
  const session = advanced.session.snapshot;
  const capabilities = advanced.capabilities.snapshot;
  const probes = advanced.probes.snapshot;
  if (
    session.state !== "new" ||
    session.routeGeneration !== accepted.value.route.routeGeneration ||
    capabilities.route !== accepted.value.route.routeId ||
    capabilities.routeGeneration !== accepted.value.route.routeGeneration ||
    probes.route !== accepted.value.route.routeId ||
    probes.routeGeneration !== accepted.value.route.routeGeneration
  ) {
    throw factoryError(
      "new session, capability ledger, and probe broker for the same route",
      "mismatched or already-open advanced lifecycle primitives",
    );
  }
  if (advanced.stdio !== null && advanced.stdio.handle !== advanced.handle) {
    throw factoryError(
      "an advanced stdio terminal whose handle is the supplied handle",
      "stdio and handle identity mismatch",
    );
  }
  if (advanced.stdio !== null && advanced.stdio.modes !== advanced.session.modes) {
    throw factoryError(
      "an advanced stdio terminal sharing the supplied session mode manager",
      "stdio and session mode-manager identity mismatch",
    );
  }
  if (
    advanced.stdio !== null &&
    (advanced.stdio.screenMode !== advanced.session.snapshot.screenMode ||
      advanced.stdio.requestedFooterHeight !== advanced.session.snapshot.requestedFooterHeight ||
      advanced.stdio.externalOutputMode !== advanced.session.snapshot.externalOutputMode)
  ) {
    throw factoryError(
      "an advanced stdio terminal sharing the supplied session screen policy",
      "stdio and session screen-mode identity mismatch",
    );
  }
}

export function resolveNodeTerminalOwnership(value: unknown): NodeTerminalOutputOwnership {
  if (value === undefined || value === "host") return "host";
  if (value === "native") return "native";
  throw factoryError(
    "terminal ownership of host or native",
    typeof value === "string" ? value : "invalid value",
  );
}

export function validateScreenConfiguration(
  screenMode: unknown,
  footerHeight: unknown,
  externalOutputMode: unknown,
): void {
  try {
    resolveScreenOptions(screenMode, footerHeight, externalOutputMode);
  } catch (cause: unknown) {
    throw factoryError(
      "a valid terminal screen configuration",
      cause instanceof Error ? cause.message : "invalid screen configuration",
    );
  }
}

/** Native terminal owners do not expose a complete suspend/resume lifecycle. */
export function rejectUnsupportedNodeJobControl<State, Root>(
  options: NodeTerminalAppFactoryOptions<State, Root>,
  terminalOwnership: NodeTerminalOutputOwnership,
): void {
  if (terminalOwnership !== "native" || options.jobControl !== true) return;
  throw factoryError(
    "jobControl supported by the selected terminal owner",
    "native terminal ownership does not provide suspend/resume restoration",
  );
}

/** Native terminal owners keep the alternate screen or a split footer on the main screen. */
export function rejectUnsupportedNodeScreenMode<State, Root>(
  options: NodeTerminalAppFactoryOptions<State, Root>,
  terminalOwnership: NodeTerminalOutputOwnership,
): void {
  if (terminalOwnership !== "native" || options.screenMode === undefined) return;
  if (options.screenMode === "alternate-screen" || options.screenMode === "split-footer") return;
  throw factoryError(
    "alternate-screen or split-footer for native terminal ownership",
    `native terminal ownership does not support ${options.screenMode}`,
  );
}

function isAdvancedAssemblyShape(value: unknown): value is NodeTerminalAppAdvancedAssembly {
  if (!isRecord(value)) return false;
  if (!isPlatformAdapter(value.adapter) || !isTerminalHandle(value.handle)) return false;
  if (!isRecord(value.clock) || typeof value.clock.now !== "function") return false;
  if (!isRecord(value.routeConfiguration) || !isRecord(value.selection)) return false;

  const teardown = value.teardown;
  if (!isRecord(teardown) || !isRecord(teardown.scheduler)) return false;
  const timeoutMs = teardown.timeoutMs;
  if (
    typeof teardown.scheduler.schedule !== "function" ||
    typeof timeoutMs !== "number" ||
    !Number.isSafeInteger(timeoutMs) ||
    timeoutMs <= 0 ||
    timeoutMs > 5_000
  ) {
    return false;
  }

  const stdio = value.stdio;
  if (stdio === null) return true;
  if (
    !isRecord(stdio) ||
    !isTerminalHandle(stdio.handle) ||
    !(stdio.modes instanceof ModeLeaseManager) ||
    !isRecord(stdio.sink)
  ) {
    return false;
  }
  return typeof stdio.sink.write === "function";
}

function isPlatformAdapter(value: unknown): value is PlatformAdapter {
  if (!isRecord(value)) return false;
  return (
    (value.kind === "conpty" || value.kind === "plain" || value.kind === "posix-tty") &&
    typeof value.version === "string" &&
    typeof value.validate === "function"
  );
}

function isTerminalHandle(value: unknown): boolean {
  if (!isRecord(value)) return false;
  return (
    typeof value.open === "function" &&
    typeof value.read === "function" &&
    typeof value.close === "function"
  );
}

function validateAdvancedSelection(advanced: NodeTerminalAppAdvancedAssembly): void {
  const modes = advanced.selection.modes;
  if (
    typeof advanced.selection.rawMode !== "boolean" ||
    !isRecord(modes) ||
    typeof modes.alternateScreen !== "boolean" ||
    typeof modes.bracketedPaste !== "boolean" ||
    typeof modes.cursor !== "boolean" ||
    typeof modes.mouse !== "boolean"
  ) {
    throw factoryError("a complete platform mode selection", "invalid advanced mode selection");
  }
  if (advanced.routeConfiguration.kind !== advanced.selection.kind) {
    throw factoryError(
      "a route configuration and platform selection for the same route kind",
      "mismatched advanced route and selection",
    );
  }
  if (!routeEvidenceMatchesSelection(advanced.routeConfiguration.route, advanced.selection)) {
    throw factoryError(
      "route evidence scoped to the advanced platform selection",
      "advanced route evidence does not match its selected route",
    );
  }
  const routeProfile = advanced.routeConfiguration.profile;
  const selectedProfile = advanced.selection.profile;
  if (advanced.selection.kind === "plain") {
    if (
      routeProfile.kind !== "plain" ||
      selectedProfile.kind !== "plain" ||
      advanced.selection.rawMode ||
      Object.values(modes).some((enabled) => enabled)
    ) {
      throw factoryError(
        "a plain route with a plain platform profile",
        "mismatched advanced plain route profile",
      );
    }
    return;
  }
  if (advanced.selection.kind === "conpty") {
    if (
      routeProfile.kind !== "conpty-ansi-vt" ||
      selectedProfile.kind !== "ansi" ||
      !advanced.selection.rawMode
    ) {
      throw factoryError(
        "a ConPTY route with an ANSI platform profile",
        "mismatched advanced ConPTY route profile",
      );
    }
    return;
  }
  if (
    routeProfile.kind !== "posix-tty" ||
    selectedProfile.kind !== "terminfo" ||
    !advanced.selection.rawMode ||
    routeProfile.terminfoProfile !== selectedProfile.name
  ) {
    throw factoryError(
      "a POSIX route with a matching terminfo platform profile",
      "mismatched advanced POSIX route profile",
    );
  }
  if (!isPosixProfileSelectionConsistent(advanced.selection)) {
    throw factoryError(
      "a POSIX selection with modes proven by its terminal profile",
      "advanced POSIX selection overclaims terminal capabilities",
    );
  }
}

function routeEvidenceMatchesSelection(
  route: NodeTerminalAppAdvancedAssembly["routeConfiguration"]["route"],
  selection: NodeTerminalAppAdvancedAssembly["selection"],
): boolean {
  const topology = route.topology;
  if (topology.length === 0) return false;
  if (selection.kind === "conpty") return topology.some((hop) => hop.kind === "conpty");
  const routeKind = selection.route;
  if (routeKind === undefined || routeKind === "direct") {
    return topology.some((hop) => hop.kind === "terminal");
  }
  if (routeKind === "pipe") {
    return topology.some((hop) => hop.kind === "terminal" && hop.name === "pipe");
  }
  return topology.some((hop) => hop.kind === routeKind);
}

function validateProfileForSelection(
  profile: PlatformEncoderProfile,
  selection: PlatformProfileSelection,
): void {
  validateEncoderProfile(profile);
  if (!isEncoderProfileCompatibleWithSelection(profile, selection)) {
    throw factoryError(
      "an encoder profile compatible with the selected terminal route",
      "an incompatible encoder profile",
    );
  }
}

export function resolveProfile(
  profile: PlatformEncoderProfile | undefined,
  selection: PlatformProfileSelection,
): PlatformEncoderProfile {
  const resolved = profile ?? selection.profile;
  validateProfileForSelection(resolved, selection);
  return resolved;
}

function definedOption(options: object, key: string): boolean {
  return (
    Object.prototype.hasOwnProperty.call(options, key) && Reflect.get(options, key) !== undefined
  );
}

export function validateFactoryOptions<State, Root>(
  options: TerminalAppFactoryOptions<State, Root>,
): TerminalAppFactoryOptions<State, Root> {
  validateScreenConfiguration(options.screenMode, options.footerHeight, options.externalOutputMode);
  if (!(options.host instanceof NodeTerminalHost)) {
    throw factoryError("an injected NodeTerminalHost", "a different host value");
  }
  if (!(options.interaction instanceof InputInteractionHost)) {
    throw factoryError("an injected InputInteractionHost", "a different interaction value");
  }
  if (!(options.session instanceof TerminalSession)) {
    throw factoryError("an injected TerminalSession", "a different session value");
  }
  const hostSnapshot = options.host.snapshot;
  const sessionSnapshot = options.session.snapshot;
  if (hostSnapshot.state !== "new") {
    throw factoryError("a new terminal host", hostSnapshot.state);
  }
  if (sessionSnapshot.state !== "new") {
    throw factoryError("a new terminal session", sessionSnapshot.state);
  }
  if (
    hostSnapshot.session.surfaceId !== sessionSnapshot.surfaceId ||
    hostSnapshot.session.surfaceKind !== sessionSnapshot.surfaceKind ||
    hostSnapshot.session.routeGeneration !== sessionSnapshot.routeGeneration
  ) {
    throw factoryError(
      "a host and session with matching lifecycle identity",
      "mismatched session inputs",
    );
  }
  if (
    options.screenMode !== undefined ||
    options.footerHeight !== undefined ||
    options.externalOutputMode !== undefined
  ) {
    const screen = resolveScreenOptions(
      options.screenMode,
      options.footerHeight,
      options.externalOutputMode,
    );
    if (
      screen.screenMode !== sessionSnapshot.screenMode ||
      screen.footerHeight !== sessionSnapshot.requestedFooterHeight ||
      screen.externalOutputMode !== sessionSnapshot.externalOutputMode
    ) {
      throw factoryError(
        "screen options matching the supplied terminal session",
        "mismatched session screen options",
      );
    }
  }
  validateEncoderProfile(options.profile);
  validateResourceProfile(options.resourceProfile);
  if (typeof options.renderRoot !== "function") {
    throw factoryError("a renderRoot function", typeof options.renderRoot);
  }
  if (
    typeof options.source !== "object" ||
    options.source === null ||
    typeof options.source.getSnapshot !== "function" ||
    typeof options.source.render !== "function" ||
    typeof options.source.subscribe !== "function"
  ) {
    throw factoryError("a complete terminal app source", "an incomplete source value");
  }
  return options;
}

function validateEncoderProfile(profile: PlatformEncoderProfile): void {
  if (!isRecord(profile) || typeof profile.kind !== "string") {
    throw factoryError("a plain, ANSI, or terminfo encoder profile", "an invalid profile");
  }
  if (profile.kind === "plain") return;
  if (profile.kind === "ansi") {
    if (profile.osc8 !== undefined && typeof profile.osc8 !== "boolean") {
      throw factoryError("an ANSI profile with a boolean osc8 option", "an invalid osc8 option");
    }
    validateTextSizing(profile, "an ANSI");
    return;
  }
  if (
    profile.kind === "terminfo" &&
    typeof profile.name === "string" &&
    profile.name.length > 0 &&
    profile.name.length <= 128 &&
    !hasControlCharacter(profile.name)
  ) {
    if (profile.osc8 !== undefined && typeof profile.osc8 !== "boolean") {
      throw factoryError("a terminfo profile with a boolean osc8 option", "an invalid osc8 option");
    }
    validateTextSizing(profile, "a terminfo");
    return;
  }
  throw factoryError("a bounded terminfo profile", "an invalid terminfo profile");
}

function validateTextSizing(profile: { readonly textSizing?: unknown }, kind: string): void {
  if (profile.textSizing !== undefined && typeof profile.textSizing !== "boolean") {
    throw factoryError(
      `${kind} profile with a boolean textSizing option`,
      "an invalid textSizing option",
    );
  }
}

function validateResourceProfile(profile: TerminalResourceProfile): void {
  const result = validateContractValue(
    "ResourceProfile",
    normalizeTerminalResourceProfile(profile),
  );
  if (result.ok) return;
  throw factoryError("a valid ResourceProfile contract", "an invalid resource profile");
}

export function isFacadeOptions(
  options: unknown,
): options is TerminalAppFactoryOptions<unknown, unknown> {
  return (
    isRecord(options) && ("source" in options || "renderRoot" in options || "session" in options)
  );
}

export function factoryError(expected: string, received: string): TerminalAppError {
  return new TerminalAppError(
    "SYTUI_APP_INVALID_STATE",
    expected,
    received,
    "inject a fresh validated host, interaction host, profile, session, and source",
  );
}
