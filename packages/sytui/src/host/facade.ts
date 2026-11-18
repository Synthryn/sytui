import { unreachable } from "../runtime/unreachable.ts";
import { fireAndReport } from "../runtime/promise-observation.ts";
import { waitForScheduledTerminalAppRender } from "./app-render-publication.ts";
import { assertInteractionQueueWait, isInteractionOperationOwner } from "./interaction-handlers.ts";
import type { NodeHostCloseReport, NodeHostWriteReceipt } from "./host-node.ts";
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
import { CommandRegistry } from "../core/interaction-commands.ts";
import { EventDispatcher } from "../core/interaction-events.ts";
import { FocusManager } from "../core/interaction-focus.ts";
import { HitTester } from "../core/interaction-pointer.ts";
import { type StyleEnvironment } from "../core/style-types.ts";
import type { NativeSessionHandle, NativeTerminalObservation } from "./native-public-types.ts";
import type { TextWrapProvider } from "../jsx/index.ts";
import { isLoadedNativeSession } from "./native-session-runtime-private.ts";
import { configuredViewportMatchesTerminal } from "./terminal-dimensions-trust.ts";
import { loadNativeTextWrap } from "./native-text-wrap-loader.ts";
import {
  createTerminalApp,
  type TerminalApp,
  type TerminalAppRenderContext,
  type TerminalAppRenderResult,
  type TerminalAppRunReceipt,
  type TerminalAppSnapshot,
  type TerminalAppOptions,
} from "./app.ts";
import { isLifecycleCancellation, TerminalAppError } from "./app-error.ts";
import { InputInteractionHost, type InputInteractionHostOptions } from "./interaction-host.ts";
import type { ExternalOutputMode, ScreenMode } from "./screen.ts";

const DEFAULT_SOURCE_VIEWPORT = Object.freeze({ columns: 80, rows: 24 });
const EMPTY_STYLE_ENVIRONMENT: Readonly<StyleEnvironment> = Object.freeze({});
const CLEANUP_SUCCESS = Object.freeze({ kind: "success" as const });

type NativeSshColorWitness = Readonly<{
  readonly session: Pick<
    NativeSessionHandle,
    "terminalObservation" | "nativeVectorGraphicsEvidence"
  >;
  readonly route: string;
  readonly routeGeneration: string;
  readonly epoch: string;
}>;

type CleanupOutcome =
  | Readonly<{ readonly kind: "success" }>
  | Readonly<{ readonly kind: "failure"; readonly cause: unknown }>;

/** Host-neutral terminal capabilities exposed to source render functions. */
export interface TerminalFrameRenderContext {
  readonly viewport: Readonly<{ readonly columns: number; readonly rows: number }>;
  /** Complete terminal dimensions for screen modes with a reserved region. */
  readonly terminalViewport?: Readonly<{ readonly columns: number; readonly rows: number }>;
  readonly width?: number;
  readonly height?: number;
  readonly terminalWidth?: number;
  readonly terminalHeight?: number;
  readonly styleEnvironment: Readonly<StyleEnvironment>;
  /** Rust-canonical text wrapping from the native artifact; absent without one. */
  readonly textWrap?: TextWrapProvider;
}

/** The minimal source contract needed to connect a state store to a terminal app. */
export interface TerminalFrameSource<State, Root> {
  getSnapshot(): State;
  /** Existing one-argument sources remain valid; hosts supply the context. */
  render(state: State, context?: TerminalFrameRenderContext): Root;
  subscribe(listener: () => void): () => void;
  /** Wait for deferred source invalidations to notify the facade. */
  whenIdle?: () => Promise<void>;
  /** Release source-owned resources when the facade leaves the terminal. */
  dispose?: () => void;
}

export interface TerminalAppFacadeOptions<State, Root> extends Omit<TerminalAppOptions, "render"> {
  /** Host evidence used to derive conservative style defaults. */
  readonly environment?: TerminalAppHostEnvironment;
  readonly source: TerminalFrameSource<State, Root>;
  /** Optional style overrides; mouse must match the host-owned route selection. */
  readonly styleEnvironment?: StyleEnvironment;
  /** Optional physical mouse-reporting policy retained by the host selection. */
  readonly mouseCapture?: PlatformMouseCapturePolicy;
  readonly renderRoot: (
    root: Root,
    context: TerminalAppRenderContext,
  ) => TerminalAppRenderResult | Promise<TerminalAppRenderResult>;
  /** Select which terminal region the app owns. */
  readonly screenMode?: ScreenMode;
  /** Requested footer rows when `screenMode` is `split-footer`. */
  readonly footerHeight?: number;
  /** Route writes through the configured output stream. */
  readonly externalOutputMode?: ExternalOutputMode;
  /** Internal lifecycle join that runs immediately before source disposal. */
  readonly beforeSourceCleanup?: () => void | Promise<void>;
}

export interface TerminalAppHostEnvironment {
  readonly capabilities?: PlatformModeCapabilities;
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
  readonly route?: PlatformRouteHint;
  readonly term?: string;
}

/**
 * Build the default interaction graph while allowing a facade to install
 * application callbacks without exposing registry construction to consumers.
 * The optional viewport is seeded before the first render; resize events still
 * come from the owning terminal host afterward.
 */
export function createFacadeInteractionHost(
  /** `undefined` clears an inherited callback. */
  options: {
    [K in keyof InputInteractionHostOptions]?: InputInteractionHostOptions[K] | undefined;
  } = {},
  viewport: Readonly<{ readonly columns: number; readonly rows: number }> = {
    columns: 80,
    rows: 24,
  },
  routeGeneration = "1",
): InputInteractionHost {
  const interaction = new InputInteractionHost({
    commands: options.commands ?? new CommandRegistry(),
    dispatcher: options.dispatcher ?? new EventDispatcher(),
    focus: options.focus ?? new FocusManager(),
    hitTester: options.hitTester ?? new HitTester(),
    ...(options.onCommand === undefined ? {} : { onCommand: options.onCommand }),
    ...(options.onCommandAsync === undefined ? {} : { onCommandAsync: options.onCommandAsync }),
    ...(options.onKey === undefined ? {} : { onKey: options.onKey }),
    ...(options.onKeyAsync === undefined ? {} : { onKeyAsync: options.onKeyAsync }),
    ...(options.onMouse === undefined ? {} : { onMouse: options.onMouse }),
    ...(options.onMouseAsync === undefined ? {} : { onMouseAsync: options.onMouseAsync }),
    ...(options.onPointerContinuation === undefined
      ? {}
      : { onPointerContinuation: options.onPointerContinuation }),
    ...(options.onPaste === undefined ? {} : { onPaste: options.onPaste }),
    ...(options.onPasteAsync === undefined ? {} : { onPasteAsync: options.onPasteAsync }),
    ...(options.onResize === undefined ? {} : { onResize: options.onResize }),
    ...(options.onText === undefined ? {} : { onText: options.onText }),
    ...(options.onTextAsync === undefined ? {} : { onTextAsync: options.onTextAsync }),
    ...(options.onLifecycleInvalidate === undefined
      ? {}
      : { onLifecycleInvalidate: options.onLifecycleInvalidate }),
    ...(options.lifecycle === undefined ? {} : { lifecycle: options.lifecycle }),
    ...(options.compositeKeyRouterOptions === undefined
      ? {}
      : { compositeKeyRouterOptions: options.compositeKeyRouterOptions }),
    ...(options.defaultFocusTarget === undefined
      ? {}
      : { defaultFocusTarget: options.defaultFocusTarget }),
  });
  const seeded = interaction.dispatch({
    type: "resize",
    columns: viewport.columns,
    rows: viewport.rows,
    routeGeneration,
  });
  if (!seeded.ok) {
    throw new TerminalAppError(
      "SYTUI_APP_INVALID_STATE",
      "an interaction host accepting its initial viewport",
      seeded.error.code,
      seeded.error.remedy,
    );
  }
  return interaction;
}

/**
 * Owns the bridge between an application source and a TerminalApp. The source
 * remains owned by the caller; facade cleanup removes its listener and invokes
 * the optional source disposer exactly once.
 */
export class TerminalAppFacade<State, Root> {
  readonly #app: TerminalApp;
  readonly #source: TerminalFrameSource<State, Root>;
  #styleEnvironment: Readonly<StyleEnvironment>;
  readonly #styleEnvironmentState: { value: Readonly<StyleEnvironment> };
  readonly #nativeObservationResolver:
    | ((
        observation: NativeTerminalObservation,
        witness?: NativeSshColorWitness,
      ) => Readonly<StyleEnvironment>)
    | undefined;
  #unsubscribe: (() => void) | null;
  #disposed = false;
  #cleanupOperation: Promise<CleanupOutcome> | null = null;
  #closeOperation: Promise<NodeHostCloseReport> | null = null;
  #lastError: unknown = null;
  #pending = false;
  #scheduled: Promise<NodeHostWriteReceipt | null> | null = null;
  #beforeFirstRender: (() => void) | undefined;
  #beforeRender: (() => void) | undefined;
  readonly #beforeSourceCleanup: (() => void | Promise<void>) | undefined;
  #beforeSourceCleanupOperation: Promise<void> | null = null;

  constructor(
    app: TerminalApp,
    source: TerminalFrameSource<State, Root>,
    styleEnvironment: Readonly<StyleEnvironment> = EMPTY_STYLE_ENVIRONMENT,
    beforeSourceCleanup?: () => void | Promise<void>,
    styleEnvironmentState: { value: Readonly<StyleEnvironment> } = { value: styleEnvironment },
    nativeObservationResolver?: (
      observation: NativeTerminalObservation,
      witness?: NativeSshColorWitness,
    ) => Readonly<StyleEnvironment>,
  ) {
    this.#app = app;
    this.#source = source;
    this.#styleEnvironment = styleEnvironment;
    this.#styleEnvironmentState = styleEnvironmentState;
    this.#nativeObservationResolver = nativeObservationResolver;
    this.#beforeSourceCleanup = beforeSourceCleanup;
    this.#unsubscribe = source.subscribe(() => this.sourceChanged());
  }

  get app(): TerminalApp {
    return this.#app;
  }

  setBeforeHostClose(callback: NonNullable<TerminalAppOptions["beforeHostClose"]>): void {
    this.#app.setBeforeHostClose(callback);
  }

  /** @internal */
  setBeforeFirstRender(callback: () => void): void {
    if (this.#app.snapshot.state !== "new" || this.#beforeFirstRender !== undefined) {
      throw new TerminalAppError(
        "SYTUI_APP_INVALID_STATE",
        "a new terminal app facade without a first-render callback",
        "first-render callback already configured or app already started",
        "configure one first-render callback before starting the terminal app",
      );
    }
    this.#beforeFirstRender = callback;
  }

  /** @internal */
  runBeforeFirstRender(): void {
    const callback = this.#beforeFirstRender;
    this.#beforeFirstRender = undefined;
    callback?.();
  }

  /** @internal */
  setBeforeRender(callback: () => void): void {
    if (this.#app.snapshot.state !== "new" || this.#beforeRender !== undefined) {
      throw new TerminalAppError(
        "SYTUI_APP_INVALID_STATE",
        "a new terminal app facade without a render callback",
        "render callback already configured or app already started",
        "configure one render callback before starting the terminal app",
      );
    }
    this.#beforeRender = callback;
  }

  /** @internal */
  runBeforeRender(): void {
    this.#pending = false;
    this.#beforeRender?.();
  }

  get source(): TerminalFrameSource<State, Root> {
    return this.#source;
  }

  /** The single host-derived style environment used by source and root renders. */
  get styleEnvironment(): Readonly<StyleEnvironment> {
    return this.#styleEnvironment;
  }

  setNativeObservation(
    observation: NativeTerminalObservation,
    witness?: NativeSshColorWitness,
  ): void {
    const next = this.#nativeObservationResolver?.(observation, witness);
    if (next === undefined) return;
    this.#styleEnvironment = next;
    this.#styleEnvironmentState.value = next;
  }

  get snapshot(): TerminalAppSnapshot {
    return this.#app.snapshot;
  }

  /** An automatic source refresh failure, if one occurred without an awaiter. */
  get lastError(): unknown {
    return this.#lastError;
  }

  start(): Promise<TerminalAppSnapshot> {
    this.assertOpen();
    const operation = this.#app.start().then(async (snapshot) => {
      if (!this.#pending || this.#app.snapshot.state !== "active") return snapshot;
      await this.scheduleRender();
      return this.#app.snapshot;
    });
    return this.failWithCleanup(operation);
  }

  run(): Promise<TerminalAppRunReceipt> {
    this.assertOpen();
    return this.completeLifecycle(this.#app.run());
  }

  close(): Promise<NodeHostCloseReport> {
    if (this.#closeOperation !== null) return this.#closeOperation;
    const operation = this.completeLifecycle(this.#app.close());
    this.#closeOperation = operation;
    return operation;
  }

  /** Mark source state dirty and render once the app is active. */
  invalidate(): Promise<NodeHostWriteReceipt | null> {
    this.assertOpen();
    const inInputHandler = this.#app.isInputHandlerContext();
    const inRenderHandler = isInteractionOperationOwner(this.#app);
    if (!(inInputHandler && this.#scheduled !== null)) this.#pending = true;
    const state = this.#app.snapshot.state;
    if (state === "new" || state === "opening") {
      return Promise.resolve(null);
    }
    if (state !== "active") return this.failWithCleanup(this.#app.requestRender());
    if (inRenderHandler) {
      this.requestAcknowledgedRender();
      return Promise.resolve(null);
    }
    const operation = this.scheduleRender();
    if (inInputHandler) {
      void this.failWithCleanup(operation).catch((cause: unknown) => {
        this.recordBackgroundFailure(cause);
      });
      return Promise.resolve(null);
    }
    return this.failWithCleanup(operation);
  }

  /** Mark the next post-resume render as a complete terminal recovery frame. */
  resumeFromJobControl(): void {
    if (this.#disposed) return;
    this.#app.invalidateForTerminalRecovery();
    this.#pending = true;
    if (this.#app.snapshot.state === "active") this.scheduleAutomatically();
  }

  /** Stop any pending source refresh before a synchronous job-control stop. */
  suspendForJobControl(): void {
    if (this.#disposed) return;
    this.#app.invalidateForTerminalRecovery();
  }

  /** Wait for a source-triggered render already queued by the facade. */
  async whenIdle(): Promise<void> {
    assertInteractionQueueWait(this.#app, "whenIdle");
    await this.#app.whenIdle();
    while (true) {
      await this.#source.whenIdle?.();
      const scheduled = this.#scheduled;
      if (scheduled === null) return;
      await scheduled;
    }
  }

  dispose(): void {
    void this.cleanupSource().catch((cause: unknown) => {
      this.#lastError ??= cause;
    });
  }

  private sourceChanged(): void {
    if (this.#disposed) return;
    this.#pending = true;
    if (this.#app.snapshot.state !== "active") return;
    if (isInteractionOperationOwner(this.#app)) this.requestAcknowledgedRender();
    else this.scheduleAutomatically();
  }

  private scheduleRender(): Promise<NodeHostWriteReceipt | null> {
    if (this.#scheduled !== null) return this.#scheduled;
    let operation: Promise<NodeHostWriteReceipt | null>;
    if (!this.#pending || this.#app.snapshot.state !== "active") {
      operation = Promise.resolve(null);
    } else {
      this.#pending = false;
      const request = this.#app.requestRender({ settleDuringInput: "acknowledge" });
      const idle = waitForScheduledTerminalAppRender(this.#app);
      operation = Promise.all([request, idle]).then(([output]) => output);
    }
    const tracked = operation.then(
      (output) => {
        this.#scheduled = null;
        if (this.#pending && this.#app.snapshot.state === "active") this.scheduleAutomatically();
        return output;
      },
      (cause: unknown) => {
        this.#scheduled = null;
        throw cause;
      },
    );
    this.#scheduled = tracked;
    return tracked;
  }

  private scheduleAutomatically(): void {
    void this.failWithCleanup(this.scheduleRender()).catch((cause: unknown) => {
      this.recordBackgroundFailure(cause);
    });
  }

  private requestAcknowledgedRender(): void {
    fireAndReport(this.#app.requestRender({ settleDuringInput: "acknowledge" }), (cause) =>
      this.recordBackgroundFailure(cause),
    );
  }

  private recordBackgroundFailure(cause: unknown): void {
    // A close the app started itself (EOF, unavailable terminal) cancels a render still in
    // flight; that cancellation is the close, not a facade failure.
    if (this.#closeOperation !== null || isLifecycleCancellation(cause)) return;
    this.#lastError = cause;
  }

  private failWithCleanup<Value>(operation: Promise<Value>): Promise<Value> {
    return operation.catch(async (cause: unknown) => {
      throw await this.combineWithCleanup(cause);
    });
  }

  private completeLifecycle<Value>(operation: Promise<Value>): Promise<Value> {
    return operation.then(
      async (value) => {
        const cleanup = await this.cleanupSource();
        if (cleanup.kind === "failure") throw cleanup.cause;
        return value;
      },
      async (cause: unknown) => {
        const cleanup = await this.cleanupSource();
        if (cleanup.kind === "failure") {
          throw new AggregateError(
            [cause, cleanup.cause],
            "SyTUI terminal app and source cleanup failed",
          );
        }
        throw cause;
      },
    );
  }

  private beforeSourceCleanup(): Promise<void> {
    if (this.#beforeSourceCleanupOperation !== null) return this.#beforeSourceCleanupOperation;
    const operation = Promise.resolve().then(() => this.#beforeSourceCleanup?.());
    this.#beforeSourceCleanupOperation = operation.then(() => undefined);
    return this.#beforeSourceCleanupOperation;
  }

  private async combineWithCleanup(cause: unknown): Promise<unknown> {
    const cleanup = await this.cleanupSource();
    if (cleanup.kind === "success") return cause;
    const combined = new AggregateError(
      [cause, cleanup.cause],
      "SyTUI terminal app and source cleanup failed",
    );
    return combined;
  }

  private cleanupSource(): Promise<CleanupOutcome> {
    if (this.#cleanupOperation !== null) return this.#cleanupOperation;
    this.#disposed = true;
    if (this.#beforeSourceCleanup === undefined) {
      const cleanup = this.finishSourceCleanup(this.disposeSource());
      this.#cleanupOperation = Promise.resolve(cleanup);
      return this.#cleanupOperation;
    }
    const operation = this.beforeSourceCleanup().then(
      () => this.disposeSource(),
      (cause: unknown) => {
        const sourceCleanup = this.disposeSource();
        return sourceCleanup.kind === "success"
          ? sourceCleanupFailure([cause])
          : sourceCleanupFailure([cause, sourceCleanup.cause]);
      },
    );
    this.#cleanupOperation = operation.then((cleanup) => this.finishSourceCleanup(cleanup));
    return this.#cleanupOperation;
  }

  private finishSourceCleanup(cleanup: CleanupOutcome): CleanupOutcome {
    if (cleanup.kind === "failure") this.#lastError ??= cleanup.cause;
    return cleanup;
  }

  private disposeSource(): CleanupOutcome {
    const failures: unknown[] = [];
    const unsubscribe = this.#unsubscribe;
    this.#unsubscribe = null;
    try {
      unsubscribe?.();
    } catch (cause: unknown) {
      failures.push(cause);
    }
    try {
      this.#source.dispose?.();
    } catch (cause: unknown) {
      failures.push(cause);
    }
    return sourceCleanupFailure(failures);
  }

  private assertOpen(): void {
    if (!this.#disposed) return;
    throw new TerminalAppError(
      "SYTUI_APP_INVALID_STATE",
      "an active terminal app facade",
      "disposed",
      "create a fresh terminal app facade before mounting the source",
    );
  }
}

export function createTerminalAppFacade<State, Root>(
  options: TerminalAppFacadeOptions<State, Root>,
): TerminalAppFacade<State, Root> {
  const { source, renderRoot, ...appOptions } = options;
  const styleEnvironment = resolveStyleEnvironment(options);
  const styleEnvironmentState = { value: styleEnvironment };
  const beforeFirstRender = { callback: (): void => undefined };
  const beforeRender = { callback: (): void => undefined };
  let textWrap: TextWrapProvider | undefined;
  let textWrapLoaded = false;
  const app = createTerminalApp({
    ...appOptions,
    render: (context) => {
      beforeFirstRender.callback();
      beforeRender.callback();
      if (!textWrapLoaded) {
        textWrap = loadNativeTextWrap();
        textWrapLoaded = true;
      }
      const sourceContext: TerminalFrameRenderContext = {
        ...(textWrap === undefined ? {} : { textWrap }),
        ...(context.height === undefined ? {} : { height: context.height }),
        ...(context.terminalWidth === undefined || context.terminalHeight === undefined
          ? {}
          : {
              terminalViewport: Object.freeze({
                columns: context.terminalWidth,
                rows: context.terminalHeight,
              }),
            }),
        ...(context.terminalHeight === undefined ? {} : { terminalHeight: context.terminalHeight }),
        ...(context.terminalWidth === undefined ? {} : { terminalWidth: context.terminalWidth }),
        viewport: context.interaction.viewport ?? DEFAULT_SOURCE_VIEWPORT,
        ...(context.width === undefined ? {} : { width: context.width }),
        styleEnvironment: styleEnvironmentState.value,
      };
      return renderRoot(source.render(source.getSnapshot(), sourceContext), context);
    },
  });
  const facade = new TerminalAppFacade(
    app,
    source,
    styleEnvironment,
    options.beforeSourceCleanup,
    styleEnvironmentState,
    (nativeObservation, witness) =>
      resolveStyleEnvironment(
        {
          ...options,
          environment: { ...options.environment, nativeObservation },
        },
        witness,
      ),
  );
  beforeFirstRender.callback = () => facade.runBeforeFirstRender();
  beforeRender.callback = () => facade.runBeforeRender();
  return facade;
}

function resolveStyleEnvironment<State, Root>(
  options: TerminalAppFacadeOptions<State, Root>,
  witness?: NativeSshColorWitness,
): Readonly<StyleEnvironment> {
  const hostEnvironment = options.environment ?? {};
  const outputIsTTY = hostEnvironment.outputIsTTY ?? false;
  const selection = selectPlatformProfile({
    ...hostEnvironment,
    ...(options.mouseCapture === undefined ? {} : { mouseCapture: options.mouseCapture }),
  });
  const { nativeObservation, physicalColorDepth, conservativeNoColor, noColorAbsolute } =
    resolveColorEnvironment(hostEnvironment, outputIsTTY, selection, witness);
  const defaults: StyleEnvironment = Object.freeze({
    ascii: conservativeNoColor,
    colorDepth: conservativeNoColor ? "monochrome" : physicalColorDepth,
    mouse: selection.modes.mouse,
    noColor: conservativeNoColor,
  });
  const explicit = options.styleEnvironment;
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
    ...explicit,
    colorDepth: minColorDepth(
      explicit?.colorDepth ?? defaults.colorDepth ?? "monochrome",
      physicalColorDepth,
    ),
  };
  if (merged.noColor === true || merged.colorDepth === "monochrome") {
    merged.noColor = true;
    merged.colorDepth = "monochrome";
  }
  if (noColorAbsolute) {
    merged.noColor = true;
    merged.colorDepth = "monochrome";
  }
  return Object.freeze(merged);
}

function resolveColorEnvironment(
  hostEnvironment: TerminalAppHostEnvironment,
  outputIsTTY: boolean,
  selection: PlatformProfileSelection,
  witness?: NativeSshColorWitness,
): Readonly<{
  readonly nativeObservation: NativeTerminalObservation | undefined;
  readonly physicalColorDepth: NonNullable<StyleEnvironment["colorDepth"]>;
  readonly conservativeNoColor: boolean;
  readonly noColorAbsolute: boolean;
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
  const noColorAbsolute = hostEnvironment.noColor === true;
  const routeMatchedCapabilities =
    capabilityRouteMatches(hostEnvironment.capabilities?.route, selection.route) &&
    selection.route !== "ssh";
  const observedColorDepth = nativePhysical
    ? nativeObservation?.outputIsTerminal === true
      ? (nativeObservation.colorDepth ?? "monochrome")
      : "monochrome"
    : nativeHeadless
      ? undefined
      : routeMatchedCapabilities
        ? colorDepthValue(hostEnvironment.capabilities?.colorDepth)
        : undefined;
  const routeColorDepth =
    nativeHeadless ||
    selection.route === "ssh" ||
    (selection.kind === "plain" && !nativePhysicalOutput)
      ? "monochrome"
      : termColorDepth(hostEnvironment.colorTerm, hostEnvironment.term);
  const physicalColorDepth = observedColorDepth ?? routeColorDepth;
  const conservativeNoColor =
    noColorAbsolute ||
    (!outputIsTTY && !nativePhysicalOutput) ||
    (hostEnvironment.term === "dumb" && !nativePhysicalOutput) ||
    (selection.kind === "plain" && !nativePhysicalOutput) ||
    physicalColorDepth === "monochrome";
  return Object.freeze({
    nativeObservation,
    physicalColorDepth,
    conservativeNoColor,
    noColorAbsolute,
  });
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
        selection.profile.kind !== "terminfo" ||
        selection.profile.name.toLowerCase() !== "xterm-kitty" ||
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
    observation.colorDepth !== "truecolor" ||
    observation.hostRoute !== witness.route ||
    observation.hostRouteGeneration !== witness.routeGeneration ||
    observation.hostRouteEpoch !== witness.epoch
  )
    return false;
  try {
    const current = witness.session.terminalObservation?.call(witness.session);
    const graphics = witness.session.nativeVectorGraphicsEvidence?.call(witness.session);
    const after = witness.session.terminalObservation?.call(witness.session);
    if (
      current === null ||
      current === undefined ||
      after === null ||
      after === undefined ||
      graphics === null ||
      graphics === undefined
    )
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
    return (
      fields.every(
        (field) => current[field] === observation[field] && after[field] === observation[field],
      ) &&
      graphics.route === witness.route &&
      graphics.routeGeneration === witness.routeGeneration &&
      graphics.epoch === witness.epoch &&
      graphics.nativeSessionGeneration === observation.nativeSessionGeneration &&
      graphics.nativeRouteGeneration === observation.nativeRouteGeneration &&
      graphics.resizeGeneration === observation.resizeGeneration
    );
  } catch {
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

function incoherentStyleOverride(received: string): TerminalAppError {
  return new TerminalAppError(
    "SYTUI_APP_INVALID_STATE",
    "style overrides coherent with the owning terminal environment",
    received,
    "remove the conflicting style override or provide matching terminal evidence",
  );
}

function sourceCleanupFailure(failures: readonly unknown[]): CleanupOutcome {
  if (failures.length === 0) return CLEANUP_SUCCESS;
  if (failures.length === 1) {
    return Object.freeze({ cause: failures[0], kind: "failure" as const });
  }
  return Object.freeze({
    cause: new AggregateError(failures, "SyTUI source cleanup failed"),
    kind: "failure" as const,
  });
}
