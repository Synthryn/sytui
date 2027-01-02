import { defaultResizeSource } from "./resize-source.ts";
import { TerminalAppError } from "./app-error.ts";
import { releaseHeldOutput } from "./held-output.ts";
import type { InterruptDecision, TerminalLender, TerminalLoan } from "./terminal-loan.ts";
import type { StdioLoanHooks } from "./stdio-lifecycle.ts";
import { omitUndefined } from "../runtime/optional.ts";
import { startTimer, type Timer } from "../runtime/timers.ts";
import { CommandRegistry } from "../core/interaction-commands.ts";
import { EventDispatcher } from "../core/interaction-events.ts";
import { FocusManager } from "../core/interaction-focus.ts";
import { HitTester } from "../core/interaction-pointer.ts";
import type { RouteEvidence } from "../spec/index.ts";

import type { TerminalAppFacade, TerminalAppFacadeOptions } from "./facade.ts";
import { CapabilityLedger } from "./capability.ts";
import { InputInteractionHost, type InputInteractionHostOptions } from "./interaction-host.ts";
import {
  NodeTerminalHost,
  type NodeHostClock,
  type NodeHostReadReceipt,
  type NodeHostTeardownScheduler,
  type NodeTerminalHandle,
  type NodeTerminalHostOptions,
} from "./host-node.ts";
import type { InputLimits } from "./input-types.ts";
import { TerminalInputDecoder } from "./terminal-input-decoder.ts";
import type { TerminalMode } from "./mode-lease.ts";
import {
  DEFAULT_TERMINAL_DIMENSIONS,
  createPlatformRouteConfiguration,
  createPlatformRouteEvidence,
  parseTerminalDimensions,
  readStreamDimensions,
  type ConptyBuildConfiguration,
  type PlatformAdapter,
  type PlatformModeCapabilities,
  type PlatformMouseCapturePolicy,
  type PlatformProfileSelection,
  type PlatformRouteHint,
  type PlatformRouteConfiguration,
  type TerminalDimensions,
  selectPlatformProfile,
} from "./platform-adapter.ts";
import { ProbeBroker } from "./probe-broker.ts";
import { SerializedWriter } from "./writer.ts";
import { isRecognizedTerminalFamily } from "./platform-selection.ts";
import { terminfoAddressesCursor } from "./terminfo-cursor.ts";
import {
  createStdioTerminal,
  lendStdioTerminal,
  type StdioJobControlSignalSource,
  type StdioInputStream,
  type StdioInputOwnership,
  type StdioOutputStream,
  type StdioResizeSource,
  type StdioSignalSource,
  type StdioTerminal,
} from "./stdio.ts";
import { TerminalSession } from "./session.ts";
import { createInlineScreen, type InlineScreen } from "./inline-screen.ts";
import {
  factoryError,
  rejectStandaloneAssemblyOverrides,
  validateAdvancedAssembly,
  resolveProfile,
} from "./terminal-assembly-validation.ts";
import type { PlatformEncoderProfile } from "./platform-profile.ts";
import type { ExternalOutputMode, ScreenMode, TerminalScreenOptions } from "./screen.ts";
import type { NativeTerminalObservation } from "./native-public-types.ts";
import { isRecord } from "../runtime/guards.ts";

/** Input is stamped and read by one clock, or a click and an Escape would be timed by when a busy app got to them. */
const MONOTONIC_CLOCK: NodeHostClock = { now: () => performance.now() };

export interface TerminalAppFactoryOptions<State, Root> extends TerminalAppFacadeOptions<
  State,
  Root
> {
  readonly session: TerminalSession;
}

/** Environment facts used to choose the safest standard Node terminal route. */
export interface NodeTerminalEnvironment {
  /** Optional route identity observed by the caller or host environment. */
  readonly route?: PlatformRouteHint;
  /** Optional mode witness scoped to the selected route. */
  readonly capabilities?: PlatformModeCapabilities;
  /** The terminal opens OSC 8 hyperlinks (no other capability is implied). */
  readonly hyperlinks?: boolean;
  /** The terminal draws Kitty text sizing (OSC 66); no other capability is implied. */
  readonly textSizing?: boolean;
  /** Immutable facts captured by a native terminal owner before rendering. */
  readonly nativeObservation?: NativeTerminalObservation;
  /** Optional physical mouse-reporting policy; omitted preserves route defaults. */
  readonly mouseCapture?: PlatformMouseCapturePolicy;
  readonly conptyBuild?: ConptyBuildConfiguration;
  /** Trusted initial viewport used by both interaction and stdio boundaries. */
  readonly dimensions?: TerminalDimensions;
  /** Optional color capability declaration from COLORTERM. */
  readonly colorTerm?: string;
  readonly inputIsTTY?: boolean;
  readonly noColor?: boolean;
  readonly outputIsTTY?: boolean;
  readonly platform?: string;
  readonly rawModeAvailable?: boolean;
  /** Custom streams are remote by default and do not inherit local env hints. */
  readonly remote?: boolean;
  /** Set by the host: `false` when the app is not on the terminal of this process. */
  readonly processTerminal?: boolean;
  /** Optional controlling-terminal resize source used when stdout is proxied. */
  readonly resizeSource?: StdioResizeSource;
  readonly term?: string;
}

/**
 * Selects the owner of terminal modes and native frame bytes.
 *
 * The Node host still owns an injected stream boundary in both modes: it reads
 * input, observes resize events, manages stream and signal listeners, and
 * closes those resources. `native` only moves physical terminal modes and
 * native-frame output to the injected native session.
 */
export type NodeTerminalOutputOwnership = "host" | "native";

/** Complete low-level assembly for callers that own a terminal boundary. */
export interface NodeTerminalAppAdvancedAssembly {
  readonly adapter: PlatformAdapter;
  readonly capabilities: CapabilityLedger;
  readonly clock: NodeHostClock;
  readonly handle: NodeTerminalHandle;
  readonly probes: ProbeBroker;
  readonly profile: PlatformEncoderProfile;
  readonly routeConfiguration: PlatformRouteConfiguration;
  readonly selection: PlatformProfileSelection;
  readonly session: TerminalSession;
  readonly stdio: StdioTerminal | null;
  readonly teardown: Readonly<{
    readonly scheduler: NodeHostTeardownScheduler;
    readonly timeoutMs: number;
  }>;
  readonly writer: SerializedWriter;
}

export interface NodeTerminalAppFactoryOptions<State, Root> extends Omit<
  TerminalAppFacadeOptions<State, Root>,
  "host" | "interaction" | "profile"
> {
  /** Supply every low-level boundary together, never piecemeal. */
  readonly advanced?: NodeTerminalAppAdvancedAssembly;
  readonly clock?: NodeHostClock;
  /** Trusted initial viewport for hosts without a reliable stream size. */
  readonly dimensions?: TerminalDimensions;
  readonly environment?: NodeTerminalEnvironment;
  /** Treat custom streams as a remote route unless explicitly disabled. */
  readonly remote?: boolean;
  /** Select which terminal region the app owns. */
  readonly screenMode?: ScreenMode;
  /** Requested footer rows when `screenMode` is `split-footer`. */
  readonly footerHeight?: number;
  /** Route writes through the configured output stream. */
  readonly externalOutputMode?: ExternalOutputMode;
  /** Request application mouse reports or leave terminal selection untouched. */
  readonly mouseCapture?: PlatformMouseCapturePolicy;
  readonly input?: StdioInputStream;
  /** Leave stdin flow with the caller instead of owning pause/resume calls. */
  readonly inputOwnership?: StdioInputOwnership;
  /** Reuse an existing interaction host instead of creating one. */
  readonly interaction?: InputInteractionHost;
  readonly interactionOptions?: InputInteractionHostOptions;
  /** Restore and reacquire POSIX terminal modes around job-control signals. */
  readonly jobControl?: boolean;
  /** Called after the session enters its suspended state and before stopping. */
  readonly jobControlSuspended?: () => void;
  /** Optional owner callback that stops the process after mode restoration. */
  readonly jobControlStop?: () => void;
  /** Called after a suspended session is resumed and its modes are reacquired. */
  readonly jobControlResume?: () => void;
  readonly onRead?: (receipt: NodeHostReadReceipt) => void;
  /** Runs when a Ctrl+C has waited unread because the terminal stopped taking output. */
  readonly onStalledInterrupt?: () => void;
  readonly output?: StdioOutputStream;
  /** Bounded parser controls used to align transport deadlines with keymaps. */
  readonly parserLimits?: Readonly<Partial<InputLimits>>;
  readonly profile?: PlatformEncoderProfile;
  /** Optional controlling-terminal resize source for non-TTY stdout routes. */
  readonly resizeSource?: StdioResizeSource;
  readonly rawMode?: boolean;
  /** Explicit process signal boundary; no process listeners are implicit. */
  readonly signalSource?: StdioSignalSource;
  /** Explicit job-control signal boundary; no process listeners are implicit. */
  readonly jobControlSource?: StdioJobControlSignalSource;
  readonly surfaceId?: string;
  readonly teardown?: Readonly<{
    readonly scheduler: NodeHostTeardownScheduler;
    readonly timeoutMs: number;
  }>;
  /**
   * Selects the terminal mode and native-frame output owner. Stream reads,
   * resize delivery, listeners, signals, and host cleanup remain Node-host
   * responsibilities even when this is `"native"`.
   */
  readonly terminalOwnership?: NodeTerminalOutputOwnership;
}

/** The complete standard assembly returned by the high-level Node factory. */
export interface NodeTerminalApp<State, Root> {
  readonly adapter: PlatformAdapter;
  readonly app: TerminalAppFacade<State, Root>;
  readonly capabilities: CapabilityLedger;
  readonly host: NodeTerminalHost;
  readonly interaction: InputInteractionHost;
  readonly probes: ProbeBroker;
  readonly selection: PlatformProfileSelection;
  readonly session: TerminalSession;
  readonly stdio: StdioTerminal | null;
  /** Lends the terminal to another program; absent when the app does not own one. */
  readonly lender?: TerminalLender;
  readonly screen: TerminalScreenOptions;
  readonly writer: SerializedWriter;
  /** Inline footer controls; they reject unless the app owns a split-footer stdio terminal. */
  readonly inline: InlineScreen;
}

export interface TerminalAppCreator {
  <State, Root>(options: TerminalAppFactoryOptions<State, Root>): TerminalAppFacade<State, Root>;
}

/** Assemble and mount a source-backed app on the standard Node terminal path. */
export function assembleNodeTerminalApp<State, Root>(
  options: NodeTerminalAppFactoryOptions<State, Root>,
  createTerminalApp: TerminalAppCreator,
  environment: NodeTerminalEnvironment,
  terminalOwnership: NodeTerminalOutputOwnership,
  input: StdioInputStream,
  output: StdioOutputStream,
): NodeTerminalApp<State, Root> {
  const advanced = options.advanced;
  if (advanced !== undefined) {
    return assembleAdvancedTerminalApp(options, advanced, createTerminalApp, environment);
  }

  rejectStandaloneAssemblyOverrides(options);
  const selection = selectNodePlatformProfile(options, environment);
  const route = createPlatformRouteEvidence(selection);
  const explicitDimensions =
    parseTerminalDimensions(options.dimensions) ?? parseTerminalDimensions(environment.dimensions);
  const dimensions = terminalViewport(explicitDimensions ?? undefined, input, output, environment);
  const terminal = createStandardTerminalBoundary(
    options,
    environment,
    selection,
    dimensions,
    terminalOwnership,
    input,
    output,
  );
  const { hostModes, lender, rawMode, screen, sessionRef, stdio } = terminal;
  const adapter = selection.adapter;
  const routeConfiguration = requirePlatformRouteConfiguration(
    route,
    selection,
    environment.conptyBuild,
  );
  const capabilities = new CapabilityLedger({
    route: route.routeId,
    routeGeneration: route.routeGeneration,
  });
  seedExplicitCapabilities(capabilities, route, selection, environment, terminalOwnership);
  const parser = createAssemblyParser(route.routeGeneration, options.parserLimits);
  const writer = new SerializedWriter(stdio.sink);
  const session = new TerminalSession(
    omitUndefined({
      externalOutputMode: screen.externalOutputMode,
      footerHeight: screen.footerHeight,
      initialModes: defaultInitialModes(selection, rawMode, hostModes),
      modes: stdio.modes,
      parser,
      routeGeneration: route.routeGeneration,
      screenMode: screen.screenMode,
      surfaceId: options.surfaceId ?? "sytui-node-terminal",
      terminalDimensions: dimensions,
      writer,
    }),
  );
  sessionRef.current = session;
  const probes = createProbeBroker(capabilities);
  const host = createHost({
    adapter,
    capabilities,
    clock: options.clock ?? MONOTONIC_CLOCK,
    handle: stdio.handle,
    ...(options.onRead === undefined ? {} : { onRead: options.onRead }),
    probes,
    route: routeConfiguration,
    session,
    teardown: options.teardown ?? {
      scheduler: defaultTeardownScheduler(),
      timeoutMs: 5_000,
    },
  });
  const interaction =
    options.interaction ??
    createInteraction(
      options.interactionOptions,
      renderDimensions(stdio.handle),
      route.routeGeneration,
    );
  const beforeInitialRender =
    explicitDimensions === null
      ? () =>
          refreshStandardViewport(
            stdio.handle,
            interaction,
            route.routeGeneration,
            (geometry): number => app.layout.rows(geometry),
          )
      : undefined;
  const app = createTerminalApp(
    omitUndefined({
      ...(beforeInitialRender === undefined ? {} : { beforeInitialRender }),
      environment,
      host,
      interaction,
      profile: resolveProfile(options.profile, selection),
      renderRoot: options.renderRoot,
      resourceProfile: options.resourceProfile,
      session,
      source: options.source,
      styleEnvironment: options.styleEnvironment,
    }),
  );
  return Object.freeze({
    adapter,
    app,
    capabilities,
    host,
    inline: createInlineScreen(app, session, stdio),
    interaction,
    ...(lender === undefined ? {} : { lender }),
    probes,
    selection,
    session,
    stdio,
    screen,
    writer,
  });
}

function createAssemblyParser(
  routeGeneration: string,
  limits: Readonly<Partial<InputLimits>> | undefined,
): TerminalInputDecoder {
  return new TerminalInputDecoder({
    routeGeneration,
    ...(limits === undefined ? {} : { limits }),
  });
}

function assembleAdvancedTerminalApp<State, Root>(
  options: NodeTerminalAppFactoryOptions<State, Root>,
  advanced: NodeTerminalAppAdvancedAssembly,
  createTerminalApp: TerminalAppCreator,
  environment: NodeTerminalEnvironment,
): NodeTerminalApp<State, Root> {
  if (!isRecord(advanced)) {
    throw factoryError("a complete advanced terminal assembly", "an invalid assembly value");
  }
  validateAdvancedAssembly(options, advanced);
  const interaction = options.interaction ?? createInteraction(options.interactionOptions);
  const host = createHost({
    adapter: advanced.adapter,
    capabilities: advanced.capabilities,
    clock: advanced.clock,
    handle: advanced.handle,
    ...(options.onRead === undefined ? {} : { onRead: options.onRead }),
    probes: advanced.probes,
    route: advanced.routeConfiguration,
    session: advanced.session,
    teardown: advanced.teardown,
  });
  const app = createTerminalApp(
    omitUndefined({
      environment,
      host,
      interaction,
      profile: advanced.profile,
      renderRoot: options.renderRoot,
      resourceProfile: options.resourceProfile,
      session: advanced.session,
      source: options.source,
      styleEnvironment: options.styleEnvironment,
    }),
  );
  return Object.freeze({
    adapter: advanced.adapter,
    app,
    capabilities: advanced.capabilities,
    host,
    inline: createInlineScreen(app, advanced.session, advanced.stdio),
    interaction,
    probes: advanced.probes,
    selection: advanced.selection,
    session: advanced.session,
    stdio: advanced.stdio,
    screen: {
      screenMode: advanced.session.snapshot.screenMode,
      footerHeight: advanced.session.snapshot.requestedFooterHeight,
      externalOutputMode: advanced.session.snapshot.externalOutputMode,
    },
    writer: advanced.writer,
  });
}

function isEnabledOverride(value: unknown): boolean {
  return value === undefined || value === true;
}

function selectNodePlatformProfile<State, Root>(
  options: NodeTerminalAppFactoryOptions<State, Root>,
  environment: NodeTerminalEnvironment,
): PlatformProfileSelection {
  return selectPlatformProfile(
    options.mouseCapture === undefined
      ? environment
      : { ...environment, mouseCapture: options.mouseCapture },
  );
}

function resolveResizeSource<State, Root>(
  options: NodeTerminalAppFactoryOptions<State, Root>,
  environment: NodeTerminalEnvironment,
  output: StdioOutputStream,
): StdioResizeSource | undefined {
  if (options.resizeSource !== undefined) return options.resizeSource;
  if (environment.resizeSource !== undefined) return environment.resizeSource;
  // The signal is about the terminal of this process.
  if (environment.processTerminal === false) return undefined;
  return defaultResizeSource(
    environment.platform,
    output,
    environment.outputIsTTY === true,
    environment.inputIsTTY === true,
  );
}

function requirePlatformRouteConfiguration(
  route: RouteEvidence,
  selection: PlatformProfileSelection,
  conptyBuild?: ConptyBuildConfiguration,
): PlatformRouteConfiguration {
  const configuration = createPlatformRouteConfiguration(route, selection, conptyBuild);
  if (configuration === null) {
    throw factoryError(
      "a complete platform route configuration",
      "incoherent platform selection or missing ConPTY build",
    );
  }
  return configuration;
}

interface StandardTerminalBoundary {
  readonly hostModes: PlatformProfileSelection["modes"];
  readonly rawMode: boolean;
  readonly screen: TerminalScreenOptions;
  readonly sessionRef: { current: TerminalSession | null };
  readonly stdio: StdioTerminal;
  readonly lender?: TerminalLender;
}

function createStandardTerminalBoundary<State, Root>(
  options: NodeTerminalAppFactoryOptions<State, Root>,
  environment: NodeTerminalEnvironment,
  selection: PlatformProfileSelection,
  dimensions: TerminalDimensions,
  terminalOwnership: NodeTerminalOutputOwnership,
  input: StdioInputStream,
  output: StdioOutputStream,
): StandardTerminalBoundary {
  const nativeOwnership = terminalOwnership === "native";
  const selectedModes =
    options.screenMode === undefined || options.screenMode === "alternate-screen"
      ? selection.modes
      : Object.freeze({ ...selection.modes, alternateScreen: false });
  const hostModes = nativeOwnership
    ? Object.freeze({ alternateScreen: false, bracketedPaste: false, cursor: false, mouse: false })
    : selectedModes;
  const rawMode = nativeOwnership ? false : selection.rawMode && isEnabledOverride(options.rawMode);
  const resizeSource = resolveResizeSource(options, environment, output);
  const jobControl = options.jobControl === true && selection.kind === "posix-tty";
  const sessionRef = { current: null as TerminalSession | null };
  const suspendOwner = (): void => {
    const report = requireJobControlSession(sessionRef.current).suspendSync();
    const error = report.errors[0];
    if (error !== undefined) throw error;
    options.jobControlSuspended?.();
  };
  const resumeOwner = (): void => {
    const report = requireJobControlSession(sessionRef.current).resumeSync();
    const error = report.errors[0];
    if (error !== undefined) throw error;
    options.jobControlResume?.();
  };
  const stdio = createStdioTerminal(
    omitUndefined({
      clock: options.clock ?? MONOTONIC_CLOCK,
      dimensions,
      input,
      ...(options.inputOwnership === undefined ? {} : { inputOwnership: options.inputOwnership }),
      inputIsTTY: environment.inputIsTTY,
      modes: hostModes,
      onStalledInterrupt: options.onStalledInterrupt,
      output,
      outputIsTTY: environment.outputIsTTY,
      processTerminal: environment.processTerminal !== false,
      screenMode: options.screenMode,
      footerHeight: options.footerHeight,
      externalOutputMode: options.externalOutputMode,
      rawMode,
      ...(resizeSource === undefined ? {} : { resizeSource }),
      surfaceId: options.surfaceId ?? "sytui-node-terminal",
      ...(options.signalSource === undefined ? {} : { signalSource: options.signalSource }),
      ...(options.jobControlSource === undefined
        ? {}
        : { jobControlSource: options.jobControlSource }),
      ...(jobControl
        ? {
            jobControl: true,
            jobControlResume: resumeOwner,
            jobControlStop: () => {
              suspendOwner();
              // After the screen is given back and before the process stops.
              releaseHeldOutput();
              options.jobControlStop?.();
            },
          }
        : {}),
    }),
  );
  const lender =
    selection.kind === "plain"
      ? undefined
      : createLender(selection.kind, sessionRef, stdio, {
          suspend: suspendOwner,
          resume: resumeOwner,
          stop: () => options.jobControlStop?.(),
        });
  return Object.freeze({
    ...(lender === undefined ? {} : { lender }),
    hostModes,
    rawMode,
    screen: {
      screenMode: stdio.screenMode,
      footerHeight: stdio.handle.requestedFooterHeight,
      externalOutputMode: stdio.externalOutputMode,
    },
    sessionRef,
    stdio,
  });
}

function defaultInitialModes(
  selection: PlatformProfileSelection,
  rawModeEnabled: boolean,
  ownedModes: PlatformProfileSelection["modes"],
): readonly TerminalMode[] {
  if (selection.kind === "plain") return [];
  const initialModes: TerminalMode[] = [];
  if (rawModeEnabled) initialModes.push("raw");
  if (ownedModes.alternateScreen) initialModes.push("alternate-screen");
  if (ownedModes.bracketedPaste) initialModes.push("bracketed-paste");
  if (ownedModes.cursor) initialModes.push("cursor");
  if (ownedModes.mouse) initialModes.push("mouse");
  return initialModes;
}

function createProbeBroker(capabilities: CapabilityLedger): ProbeBroker {
  return new ProbeBroker({
    ledger: capabilities,
    parserLeases: {
      acquire(context) {
        return Object.freeze({ ...context, release: () => undefined });
      },
    },
    querySink: { send: () => undefined },
  });
}

function seedExplicitCapabilities(
  capabilities: CapabilityLedger,
  route: RouteEvidence,
  selection: PlatformProfileSelection,
  environment: NodeTerminalEnvironment,
  terminalOwnership: NodeTerminalOutputOwnership,
): void {
  if (selection.kind === "plain") return;
  const observe = (feature: string): void => {
    capabilities.observe({
      feature,
      state: "observed",
      route: route.routeId,
      routeGeneration: route.routeGeneration,
      source: "environment",
      observedAt: "0",
    });
  };
  if (environment.hyperlinks === true) observe("osc-8");
  if (environment.textSizing === true) observe("text-sizing");
  const declared = environment.capabilities;
  // Native-owned output repaints with the same cursor controls as the host writer, so it gets the
  // same basis. Declared capabilities without `cursor` withhold it.
  if (
    declared === undefined &&
    terminalOwnership === "native" &&
    selection.modes.cursor &&
    environment.outputIsTTY === true &&
    termProvesCursor(environment.term)
  ) {
    observe("cursor");
  }
  if (declared === undefined || !capabilityRouteMatches(declared.route, selection.route)) {
    return;
  }
  if (declared.cursor === true) observe("cursor");
  if (declared.osc8 === true) observe("osc-8");
  if (declared.textSizing === true) observe("text-sizing");
  if (declared.synchronizedOutput === true) observe("sync-output");
}

// An unrecognized TERM is admitted to the interactive route, but only a terminfo entry with
// cursor addressing vouches for it here; otherwise the native cursor position probe must.
function termProvesCursor(term: string | undefined): boolean {
  return term === undefined || isRecognizedTerminalFamily(term) || terminfoAddressesCursor(term);
}

function capabilityRouteMatches(
  capabilityRoute: PlatformRouteHint | undefined,
  route: PlatformRouteHint | undefined,
): boolean {
  return capabilityRoute !== undefined && capabilityRoute === (route ?? "direct");
}

function createInteraction(
  options: InputInteractionHostOptions | undefined,
  viewport?: Readonly<{ readonly columns: number; readonly rows: number }>,
  routeGeneration = "1",
): InputInteractionHost {
  const interaction = new InputInteractionHost(
    options ?? {
      commands: new CommandRegistry(),
      dispatcher: new EventDispatcher(),
      focus: new FocusManager(),
      hitTester: new HitTester(),
    },
  );
  if (viewport !== undefined) {
    const seeded = interaction.dispatch({
      type: "resize",
      columns: viewport.columns,
      rows: viewport.rows,
      routeGeneration,
    });
    if (!seeded.ok) {
      throw factoryError("an interaction host accepting its initial viewport", seeded.error.code);
    }
  }
  return interaction;
}

function refreshStandardViewport(
  handle: StdioTerminal["handle"],
  interaction: InputInteractionHost,
  routeGeneration: string,
  layoutRows: (geometry: StdioTerminal["handle"]["geometry"]) => number,
): void {
  handle.refreshDimensions();
  const dimensions = Object.freeze({
    columns: renderDimensions(handle).columns,
    rows: layoutRows(handle.geometry),
  });
  const current = interaction.snapshot.viewport;
  if (
    current !== null &&
    current.columns === dimensions.columns &&
    current.rows === dimensions.rows
  ) {
    return;
  }
  const resized = interaction.dispatch({
    type: "resize",
    columns: dimensions.columns,
    rows: dimensions.rows,
    routeGeneration,
  });
  if (resized.ok) return;
  throw factoryError(
    "an interaction host accepting the refreshed terminal viewport",
    resized.error.code,
  );
}

function renderDimensions(terminal: StdioTerminal["handle"]): TerminalDimensions {
  const geometry = terminal.geometry;
  return Object.freeze({ columns: geometry.renderWidth, rows: geometry.renderHeight });
}

function createLender(
  kind: PlatformProfileSelection["kind"],
  sessionRef: { readonly current: TerminalSession | null },
  stdio: StdioTerminal,
  hooks: Omit<StdioLoanHooks, "interrupt">,
): TerminalLender {
  return Object.freeze({
    lend: async (interrupt: InterruptDecision): Promise<TerminalLoan> => {
      const refused =
        kind !== "posix-tty"
          ? "lending is not supported on Windows"
          : sessionRef.current?.snapshot.state === "suspended"
            ? "the terminal session is suspended"
            : null;
      if (refused !== null) {
        throw new TerminalAppError(
          "SYTUI_APP_INVALID_STATE",
          "a POSIX terminal with an active session",
          refused,
          "run the program outside the app, or resume the session first",
        );
      }
      return await lendStdioTerminal(stdio.handle, { ...hooks, interrupt });
    },
  });
}

function requireJobControlSession(session: TerminalSession | null): TerminalSession {
  if (session !== null) return session;
  throw new Error("job-control signal arrived before the terminal session opened");
}

function terminalViewport(
  explicit: TerminalDimensions | undefined,
  input: StdioInputStream | undefined,
  output: StdioOutputStream | undefined,
  environment: NodeTerminalEnvironment,
): TerminalDimensions {
  return (
    parseTerminalDimensions(explicit) ??
    (environment.outputIsTTY === true ? readStreamDimensions(output) : null) ??
    (environment.inputIsTTY === true ? readStreamDimensions(input) : null) ??
    DEFAULT_TERMINAL_DIMENSIONS
  );
}

export function defaultTeardownScheduler(): NodeHostTeardownScheduler {
  return {
    schedule(timeoutMs) {
      const { promise: expired, resolve: resolveExpired } = Promise.withResolvers<void>();
      const deadline = performance.now() + timeoutMs;
      let timer: Timer | undefined;
      const wait = (): void => {
        const remaining = deadline - performance.now();
        if (remaining <= 0) {
          resolveExpired();
        } else {
          timer = startTimer(wait, Math.min(0x7fffffff, Math.ceil(remaining)));
        }
      };
      wait();
      return Object.freeze({
        expired,
        cancel: () => timer?.cancel(),
      });
    },
  };
}

function createHost(
  options: NodeTerminalHostOptions &
    Readonly<{ readonly onRead?: (receipt: NodeHostReadReceipt) => void }>,
): NodeTerminalHost {
  const { onRead, ...hostOptions } = options;
  if (onRead === undefined) return new NodeTerminalHost(hostOptions);
  return new ObservingNodeTerminalHost({ ...hostOptions, onRead });
}

class ObservingNodeTerminalHost extends NodeTerminalHost {
  readonly #onRead: (receipt: NodeHostReadReceipt) => void;

  constructor(
    options: NodeTerminalHostOptions &
      Readonly<{ readonly onRead: (receipt: NodeHostReadReceipt) => void }>,
  ) {
    super(options);
    this.#onRead = options.onRead;
  }

  override async read(): Promise<NodeHostReadReceipt> {
    const receipt = await super.read();
    this.#onRead(receipt);
    return receipt;
  }
}
