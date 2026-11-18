import { omitUndefined } from "../runtime/optional.ts";
import type { RouteEvidence } from "../spec/index.ts";

import { CapabilityLedger } from "./capability.ts";
import type { InputEvent } from "./input-types.ts";
import { TerminalInputDecoder } from "./terminal-input-decoder.ts";
import { ModeLeaseManager, NOOP_MODE_CONTROLLER } from "./mode-lease.ts";
import {
  DEFAULT_TERMINAL_DIMENSIONS,
  parseTerminalDimensions,
  type TerminalDimensions,
} from "./platform-adapter.ts";
import { TerminalSession, type SessionParser } from "./session.ts";
import type {
  SshRemoteSessionCapabilities,
  SshRemoteSessionClock,
  SshRemoteSessionCloseReport,
  SshRemoteSessionState,
  SshSessionEnvironment,
  SshRemoteSessionOptions,
  SshRemoteSessionSnapshot,
} from "./ssh-session-types.ts";
import type { SshResourceLease } from "./ssh-resource-lease.ts";
import type { SshStreamBindings } from "./ssh-stream-binding.ts";
import type {
  SshDisconnectEvent,
  SshDisconnectReason,
  SshDuplexStream,
  SshResizeTransport,
} from "./ssh-transport.ts";
import { ScopedSshCapabilities, claimLease } from "./ssh-session-support.ts";
import {
  normalizeSshEnvironment,
  SshRemoteSessionError,
  validateCapabilities,
  validateResizeTransport,
  validateRoute,
  validateStream,
  type SshRemoteSessionErrorCode,
} from "./ssh-session-validation.ts";
import { SerializedWriter, type WriterSink } from "./writer.ts";

interface StreamDrainWaiter {
  readonly resolve: () => void;
  readonly reject: (cause: unknown) => void;
}

export type SshSessionClose = (
  reason: SshDisconnectReason,
  cause: unknown,
) => Promise<SshRemoteSessionCloseReport>;

export type SshSessionRecordFailure = (
  code: SshRemoteSessionErrorCode,
  cause: unknown,
) => SshRemoteSessionError;

export interface SshRemoteSessionContext {
  readonly owner: object;
  readonly stream: SshDuplexStream;
  readonly capabilities: CapabilityLedger;
  capabilityView: SshRemoteSessionCapabilities;
  readonly parserLease: SshResourceLease;
  readonly session: TerminalSession;
  readonly streamLease: SshResourceLease;
  readonly capabilitiesLease: SshResourceLease;
  readonly modesLease: SshResourceLease;
  readonly resize: SshResizeTransport | undefined;
  readonly clock: SshRemoteSessionClock;
  readonly onEvent: ((event: InputEvent) => void) | undefined;
  readonly onDisconnect: ((event: SshDisconnectEvent) => void | PromiseLike<void>) | undefined;
  readonly environment: SshSessionEnvironment;
  readonly subscribers: Set<(event: InputEvent) => void>;
  readonly resizeAbortControllers: Set<AbortController>;
  readonly writeAbortController: AbortController;
  readonly streamDrainWaiters: Set<StreamDrainWaiter>;
  readonly route: RouteEvidence;
  dimensions: TerminalDimensions;
  lifecycleState: SshRemoteSessionState;
  streamBindings: SshStreamBindings | null;
  bindingToken: number;
  disconnectReason: SshDisconnectReason | null;
  disconnectCause: unknown;
  failure: SshRemoteSessionError | null;
  inputBytes: number;
  quarantinedBytes: number;
  closeOperation: Promise<SshRemoteSessionCloseReport> | null;
  readonly closeWaiters: Set<(report: SshRemoteSessionCloseReport) => void>;
  openOperation: Promise<SshRemoteSessionSnapshot> | null;
  resizeTail: Promise<void>;
  streamBackpressured: boolean;
  readonly close: SshSessionClose;
  readonly recordFailure: SshSessionRecordFailure;
}

export function createSshRemoteSessionContext(
  options: SshRemoteSessionOptions,
  sink: WriterSink,
  close: SshSessionClose,
  recordFailure: SshSessionRecordFailure,
): SshRemoteSessionContext {
  const stream = validateStream(options.stream);
  const route = validateRoute(options.route);
  const resize = validateResizeTransport(options.resize);
  const environment = normalizeSshEnvironment(options.environment ?? options.env);
  const clock = options.clock ?? { now: () => performance.now() };
  const dimensions = parseTerminalDimensions(options.dimensions) ?? DEFAULT_TERMINAL_DIMENSIONS;
  const capabilities =
    options.capabilities ??
    new CapabilityLedger({
      route: route.routeId,
      routeGeneration: route.routeGeneration,
    });
  validateCapabilities(capabilities, route);
  if (options.modes !== undefined && options.modeController !== undefined) {
    throw new SshRemoteSessionError(
      "SYTUI_SSH_INVALID_STATE",
      "modes and modeController are mutually exclusive",
    );
  }
  const modes =
    options.modes ?? new ModeLeaseManager(options.modeController ?? NOOP_MODE_CONTROLLER);
  const parser: SessionParser =
    options.parser ?? new TerminalInputDecoder({ routeGeneration: route.routeGeneration });
  const onEvent = options.onEvent;
  const onDisconnect = options.onDisconnect;
  const owner = Object.freeze({});
  const claims: SshResourceLease[] = [];
  let streamLease: SshResourceLease;
  let capabilitiesLease: SshResourceLease;
  let modesLease: SshResourceLease;
  let parserLease: SshResourceLease;
  let session: TerminalSession;
  try {
    streamLease = claimLease(stream, owner, "SYTUI_SSH_STREAM_IN_USE");
    claims.push(streamLease);
    capabilitiesLease = claimLease(capabilities, owner, "SYTUI_SSH_CAPABILITIES_IN_USE");
    claims.push(capabilitiesLease);
    modesLease = claimLease(modes, owner, "SYTUI_SSH_MODES_IN_USE");
    claims.push(modesLease);
    parserLease = claimLease(parser, owner, "SYTUI_SSH_PARSER_IN_USE");
    claims.push(parserLease);
    session = new TerminalSession(
      omitUndefined({
        initialModes: options.initialModes,
        modes,
        parser,
        routeGeneration: route.routeGeneration,
        surfaceId: options.surfaceId ?? `sytui-ssh-${route.routeId}`,
        surfaceKind: options.surfaceKind,
        terminalDimensions: dimensions,
        writer: new SerializedWriter(sink),
      }),
    );
  } catch (cause: unknown) {
    for (let index = claims.length - 1; index >= 0; index -= 1) {
      claims[index]?.release(owner);
    }
    throw cause;
  }
  let context!: SshRemoteSessionContext;
  context = {
    owner,
    stream,
    capabilities,
    capabilityView: new ScopedSshCapabilities(
      capabilities,
      () => context.lifecycleState === "closed" || context.lifecycleState === "closing",
    ),
    parserLease,
    session,
    streamLease,
    capabilitiesLease,
    modesLease,
    resize,
    clock,
    onEvent,
    onDisconnect,
    environment,
    subscribers: new Set<(event: InputEvent) => void>(),
    resizeAbortControllers: new Set<AbortController>(),
    writeAbortController: new AbortController(),
    streamDrainWaiters: new Set<StreamDrainWaiter>(),
    route,
    dimensions,
    lifecycleState: "new",
    streamBindings: null,
    bindingToken: 0,
    disconnectReason: null,
    disconnectCause: null,
    failure: null,
    inputBytes: 0,
    quarantinedBytes: 0,
    closeOperation: null,
    closeWaiters: new Set<(report: SshRemoteSessionCloseReport) => void>(),
    openOperation: null,
    resizeTail: Promise.resolve(),
    streamBackpressured: false,
    close,
    recordFailure,
  };
  return context;
}

export function snapshotSshRemoteSession(
  context: SshRemoteSessionContext,
): SshRemoteSessionSnapshot {
  return Object.freeze({
    kind: "ssh-remote-session" as const,
    state: context.lifecycleState,
    route: context.route,
    routeGeneration: context.route.routeGeneration,
    dimensions: context.dimensions,
    environment: context.environment,
    capabilities: context.capabilities.snapshot,
    terminal: context.session.snapshot,
    disconnectReason: context.disconnectReason,
    failure: context.failure,
    inputBytes: context.inputBytes,
    quarantinedBytes: context.quarantinedBytes,
  });
}
