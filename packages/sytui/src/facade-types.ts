import type { DirectFramePayload } from "./host-source.ts";
import type * as PublicTypes from "./public-types.ts";
import type { NativeSessionHandle } from "./host/index.ts";
import type { UIActionRegistry } from "./jsx/index.ts";
import type { SytuiActionHandlers, SytuiActionPolicy, SytuiInputBinding } from "./input-binding.ts";
import type {
  SytuiCapabilityInspection,
  SytuiClipboard,
  SytuiNotify,
  SytuiTerminalTitle,
} from "./capabilities.ts";
import type { TextSelectionController } from "./controllers/index.ts";

declare const SYTUI_APP_STATE: unique symbol;

/** Positive terminal dimensions accepted by the high-level facade. */
export interface SytuiTerminalDimensions {
  readonly columns: number;
  readonly rows: number;
}

/** Input stream contract accepted by the high-level terminal facade. */
export interface SytuiInputStream {
  readonly columns?: number;
  readonly isRaw?: boolean;
  /** Return whether the stream is paused when the host exposes flow state. */
  readonly isPaused?: () => boolean;
  readonly isTTY?: boolean;
  readonly rows?: number;
  on(event: string, listener: (...arguments_: unknown[]) => void): unknown;
  removeListener(event: string, listener: (...arguments_: unknown[]) => void): unknown;
  pause(): unknown;
  resume(): unknown;
  setRawMode?(enabled: boolean): unknown;
}

/** Output stream contract accepted by the high-level terminal facade. */
export interface SytuiOutputStream {
  readonly columns?: number;
  readonly isTTY?: boolean;
  readonly rows?: number;
  on(event: string, listener: (...arguments_: unknown[]) => void): unknown;
  removeListener(event: string, listener: (...arguments_: unknown[]) => void): unknown;
  write(bytes: Uint8Array | string, encoding?: string, callback?: () => void): boolean;
}

export interface SytuiRenderOptions {
  readonly defaultViewport?: SytuiTerminalDimensions;
  /** Reject unsupported class utilities instead of dropping them. */
  readonly strictUtilities?: boolean;
  /** Declarative theme and semantic glyph registry used by the canonical renderer. */
  readonly theme?: PublicTypes.SytuiTheme;
  /** Style capabilities and terminal preferences applied to every rendered frame. */
  readonly styleEnvironment?: PublicTypes.StyleEnvironment;
}

/**
 * Terminal output budgets enforced by the high-level facade and Node host.
 * Other runtime and extension budgets belong to their owning host boundary.
 */
export interface SytuiResourceProfile {
  readonly profileId: string;
  readonly revision: "0.1";
  readonly outputBytes: number;
  readonly terminalOperations: number;
  readonly writeBoundaries: number;
}

/** Conservative bounded defaults for small and medium terminal applications. */
export const DEFAULT_RESOURCE_PROFILE: SytuiResourceProfile = Object.freeze({
  profileId: "sytui.default",
  revision: "0.1",
  outputBytes: 4_194_304,
  terminalOperations: 65_536,
  writeBoundaries: 16_384,
});

/** Signals the owned Node boundary can observe before restoring the terminal. */
export type SytuiProcessSignal =
  | "SIGABRT"
  | "SIGBREAK"
  | "SIGHUP"
  | "SIGINT"
  | "SIGPIPE"
  | "SIGQUIT"
  | "SIGTERM";

/** POSIX job-control signals handled by a distinct, explicitly typed hook. */
export type SytuiJobControlSignal = "SIGCONT" | "SIGTSTP";

/** Process failures that require terminal restoration before default handling. */
export type SytuiProcessFailureEvent = "uncaughtException" | "unhandledRejection";

/** Controls whether a high-level app may change stdin flow state. */
export type StdioInputOwnership = "borrowed" | "owned";

/**
 * Controls physical terminal mouse reporting independently from render styles.
 *
 * `auto` preserves route-derived defaults, `capture` uses mouse reports only
 * after the selected route has negotiated support, and `passthrough` leaves
 * terminal text selection and other terminal-owned pointer gestures intact.
 */
export type SytuiMouseCapturePolicy = "auto" | "capture" | "passthrough";

/** Terminal region owned by a high-level SyTUI application. */
export type ScreenMode = "alternate-screen" | "main-screen" | "split-footer";

/** Routing for writes through the configured output stream. */
export type ExternalOutputMode = "capture-stdout" | "passthrough";

/** Default footer size used by split-footer screen ownership. */
export const DEFAULT_FOOTER_HEIGHT = 12;

/** Signal source recorded on a completed public run receipt. */
export type SytuiRunSignal = SytuiProcessSignal | "interrupt" | "terminate";

/** Stable public outcome for one high-level terminal run. */
export type SytuiRunOutcome = "closed" | "eof" | "terminated" | "unavailable";

/** Process-signal ownership for a high-level run. */
export type SytuiSignalPolicy = "owned" | "caller";

/** Explicit job-control boundary used by the owned high-level runner. */
export interface SytuiJobControlHooks {
  on(signal: SytuiJobControlSignal, listener: () => void): unknown;
  removeListener(signal: SytuiJobControlSignal, listener: () => void): unknown;
}

/** The process boundary used by the owned high-level runner. */
export interface SytuiProcessHooks {
  on(signal: SytuiProcessSignal, listener: () => void): unknown;
  removeListener(signal: SytuiProcessSignal, listener: () => void): unknown;
  /** Signals supported by this process boundary; absent means capability is probed on use. */
  readonly supportedSignals?: readonly SytuiProcessSignal[];
  /** Restore the default action after the terminal has been closed. */
  readonly raise?: (signal: SytuiProcessSignal) => void;
  /** Observe uncaught process failures while the owned runner restores the terminal. */
  readonly onFailure?: (
    event: SytuiProcessFailureEvent,
    listener: (cause: unknown) => void,
  ) => unknown;
  readonly removeFailureListener?: (
    event: SytuiProcessFailureEvent,
    listener: (cause: unknown) => void,
  ) => unknown;
  /** Re-raise a process failure after owned terminal cleanup. */
  readonly rethrow?: (cause: unknown) => void;
}

/**
 * Complete process capabilities required by the owned high-level runner.
 * Caller-owned embeddings may provide only the hooks they use.
 */
export interface SytuiOwnedProcessHooks extends SytuiProcessHooks {
  readonly raise: (signal: SytuiProcessSignal) => void;
  readonly onFailure: (
    event: SytuiProcessFailureEvent,
    listener: (cause: unknown) => void,
  ) => unknown;
  readonly removeFailureListener: (
    event: SytuiProcessFailureEvent,
    listener: (cause: unknown) => void,
  ) => unknown;
  readonly rethrow: (cause: unknown) => void;
}

export interface SytuiInterruptOptions {
  /** Disable both raw Ctrl-C handling and process signal ownership. */
  readonly enabled?: boolean;
  /**
   * Reacquire terminal modes and repaint around POSIX job-control signals.
   * An explicit `true` works with `enabled: false` and enables `app.suspend()`.
   */
  readonly jobControl?: boolean;
  /** Optional stop callback used by an embedding process boundary. */
  readonly jobControlStop?: () => void;
  /** Explicit SIGTSTP/SIGCONT boundary; never inferred from process hooks. */
  readonly jobControlSource?: SytuiJobControlHooks;
  /** Leave process signal ownership with the caller for this high-level run. */
  readonly signalPolicy?: SytuiSignalPolicy;
  /** Inject process hooks for tests or an embedding runtime. */
  readonly process?: SytuiProcessHooks;
}

/** Immutable interaction snapshot exposed by a high-level application. */
export interface SytuiInteractionSnapshot {
  readonly focusedNodeId: bigint | null;
  readonly terminalFocused: boolean;
  readonly viewport: SytuiTerminalDimensions | null;
  /** Live prefix progress and overlap metadata for composite key routes. */
  readonly keySequence?: PublicTypes.SytuiKeySequenceProgress | null;
}

export type SytuiInteractionRoute =
  | "focus"
  | "ignored"
  | "keyboard"
  | "paste"
  | "pointer"
  | "resize"
  | "text";

/** Result of one semantic interaction route. */
export interface SytuiInteractionReceipt {
  readonly command: PublicTypes.SytuiCommandInvocation | null;
  readonly event: PublicTypes.SytuiInputEvent;
  readonly handled: boolean;
  readonly keyboard: PublicTypes.SytuiKeyboardOutcome | null;
  readonly pointer: PublicTypes.SytuiPointerOutcome | null;
  readonly route: SytuiInteractionRoute;
  readonly targetId: bigint | null;
  readonly terminalFocused: boolean;
  readonly viewport: SytuiTerminalDimensions | null;
}

/** Complete interaction metadata committed with a rendered frame. */
export interface SytuiInteractionArtifacts {
  readonly accessibility: PublicTypes.SytuiAccessibilitySnapshot;
  readonly bindings: readonly PublicTypes.SytuiCommandDefinition[];
  readonly commandTargets?: readonly PublicTypes.SytuiSceneRenderCommandTarget[];
  readonly focusOrder: readonly bigint[];
  readonly focusScopes: readonly PublicTypes.SytuiFocusScopeDefinition[];
  readonly hitRegions: readonly PublicTypes.SytuiHitRegion[];
  readonly parents: readonly PublicTypes.SytuiSceneRenderParent[];
  readonly sceneRevision: string;
  readonly sessionGeneration: string;
  readonly targets: readonly PublicTypes.SytuiInteractionTarget[];
}

/** Callback-only interaction customization; registry construction stays internal. */
export interface SytuiInteractionOptions {
  /**
   * The application's preferred focus target, read at each publication. It is
   * focused at startup and whenever focus must move because its target left;
   * valid focus, modal invoker restoration, pointer presses and roving
   * replacement keep precedence. Return null for the first eligible target.
   */
  readonly defaultFocusTarget?: () => bigint | null;
  /** Command observer; any returned value is ignored by the terminal host. */
  readonly onCommand?: (invocation: PublicTypes.SytuiCommandInvocation) => void;
  readonly onCommandAsync?: (
    invocation: PublicTypes.SytuiCommandInvocation,
    context?: PublicTypes.SytuiInteractionContext,
  ) => void | Promise<void>;
  readonly onKey?: (event: PublicTypes.SytuiInputKeyEvent) => boolean | void;
  readonly onKeyAsync?: (
    event: PublicTypes.SytuiInputKeyEvent,
    context?: PublicTypes.SytuiInteractionContext,
  ) => boolean | void | Promise<boolean | void>;
  readonly onMouse?: (event: PublicTypes.SytuiInputMouseEvent) => boolean | void;
  readonly onMouseAsync?: (
    event: PublicTypes.SytuiInputMouseEvent,
    context?: PublicTypes.SytuiInteractionContext,
  ) => boolean | void | Promise<boolean | void>;
  readonly onPaste?: (event: PublicTypes.SytuiInputPasteEvent) => boolean | void;
  readonly onPasteAsync?: (
    event: PublicTypes.SytuiInputPasteEvent,
    context?: PublicTypes.SytuiInteractionContext,
  ) => boolean | void | Promise<boolean | void>;
  readonly onResize?: (event: PublicTypes.SytuiInputResizeEvent) => void;
  /** Called for native IME start/update/end/cancel phases. */
  readonly onComposition?: (event: PublicTypes.SytuiInputTextEvent) => boolean | void;
  readonly onCompositionAsync?: (
    event: PublicTypes.SytuiInputTextEvent,
    context?: PublicTypes.SytuiInteractionContext,
  ) => boolean | void | Promise<boolean | void>;
  /** Lifecycle hooks allow embedders to observe focus and suspend cancellation. */
  readonly onFocus?: (event: PublicTypes.SytuiInputFocusEvent) => void;
  readonly onFocusAsync?: (
    event: PublicTypes.SytuiInputFocusEvent,
    context?: PublicTypes.SytuiInteractionContext,
  ) => void | Promise<void>;
  readonly onSignal?: (event: PublicTypes.SytuiInputSignalEvent) => void;
  readonly onSignalAsync?: (
    event: PublicTypes.SytuiInputSignalEvent,
    context?: PublicTypes.SytuiInteractionContext,
  ) => void | Promise<void>;
  readonly onText?: (event: PublicTypes.SytuiInputTextEvent) => boolean | void;
  readonly onTextAsync?: (
    event: PublicTypes.SytuiInputTextEvent,
    context?: PublicTypes.SytuiInteractionContext,
  ) => boolean | void | Promise<boolean | void>;
}

export type SytuiInteractionDispatchResult =
  PublicTypes.SytuiInteractionResult<SytuiInteractionReceipt>;

/** Programmatic input surface shared by terminal hosts and deterministic tests. */
export interface SytuiInteraction {
  readonly artifacts: SytuiInteractionArtifacts | null;
  readonly snapshot: SytuiInteractionSnapshot;
  dispatch(event: PublicTypes.SytuiInputEvent): SytuiInteractionDispatchResult;
  dispatchAsync(event: PublicTypes.SytuiInputEvent): Promise<SytuiInteractionDispatchResult>;
  dispatchBatchAsync(
    events: readonly PublicTypes.SytuiInputEvent[],
  ): Promise<readonly SytuiInteractionDispatchResult[]>;
  /**
   * Moves keyboard focus to one target from the latest committed artifacts, such as the
   * field a search result names. A target that is not visible, enabled and focusable is
   * refused with `interaction-focus-invalid` and focus stays where it was. A target a scroll
   * owner only clipped is focusable: the next commit scrolls its owners to reveal it.
   */
  focus(nodeId: bigint): PublicTypes.SytuiInteractionResult<bigint | null>;
  /**
   * Focuses a target when the next publication commits, if it is eligible
   * there; safe inside render and callbacks, where `focus` is refused. Call
   * `app.invalidate()` when nothing else will render.
   */
  focusOnPublish(nodeId: bigint): void;
}

/** Bounded Windows build evidence used to select the ConPTY route. */
export interface SytuiConptyBuild {
  readonly major: number;
  readonly minor: number;
  readonly build: number;
}

/** Terminal environment hints accepted by the high-level Node facade. */
export interface SytuiTerminalEnvironment {
  /**
   * A caller-provided Windows build witness. The host validates this tuple
   * before enabling ConPTY; malformed or unsupported evidence falls back to
   * the control-free route.
   */
  readonly conptyBuild?: SytuiConptyBuild;
  /** Trusted initial dimensions used when no explicit render viewport is set. */
  readonly dimensions?: SytuiTerminalDimensions;
  readonly inputIsTTY?: boolean;
  /** Optional route identity used to scope capability witnesses. */
  readonly route?: "direct" | "pipe" | "ssh" | "tmux" | "zellij" | "screen";
  /** Optional route-scoped terminal mode evidence. */
  readonly capabilities?: Readonly<{
    readonly route?: "direct" | "pipe" | "ssh" | "tmux" | "zellij" | "screen";
    readonly alternateScreen?: boolean;
    readonly bracketedPaste?: boolean;
    readonly cursor?: boolean;
    readonly mouse?: boolean;
    readonly synchronizedOutput?: boolean;
    /** The terminal opens OSC 8 hyperlinks; the engine then writes `href` as a link. */
    readonly osc8?: boolean;
    /** The terminal draws Kitty text sizing (OSC 66); the engine then honours `textScale`. */
    readonly textSizing?: boolean;
  }>;
  /** Optional environment-level physical mouse policy for host integrations. */
  readonly mouseCapture?: SytuiMouseCapturePolicy;
  /**
   * The terminal opens OSC 8 hyperlinks. Unlike `capabilities`, this declares
   * nothing else about the terminal; `run()` sets it from the `hyperlinks`
   * setting.
   */
  readonly hyperlinks?: boolean;
  /**
   * The terminal draws Kitty text sizing (OSC 66), so `textScale={2}` text is drawn at twice the
   * size. Like `hyperlinks`, it declares nothing else; `run()` sets it from the `textSizing` option.
   */
  readonly textSizing?: boolean;
  readonly noColor?: boolean;
  readonly outputIsTTY?: boolean;
  readonly platform?: string;
  readonly rawModeAvailable?: boolean;
  /** Custom streams are remote by default and do not inherit local env hints. */
  readonly remote?: boolean;
  readonly term?: string;
}

/** A native retained session supplied at the high-level facade boundary. */
export type SytuiNativeSession = NativeSessionHandle;

/**
 * Native session injection accepted by the application options.
 *
 * A session value is borrowed: the facade detaches from it but never disposes
 * it. The caller must dispose a borrowed session after the app closes if it
 * owns physical terminal modes. Injecting either form selects native
 * ownership of terminal modes and native frame bytes. The Node host still
 * owns the injected stream boundary: it reads input, forwards resize events,
 * manages stream and signal listeners, and closes those resources. A factory
 * is called at most once and its returned session is disposed by the facade.
 */
export type SytuiNativeSessionInjection = SytuiNativeSession | (() => SytuiNativeSession);

/**
 * Private-incubation host integration controls for deterministic embeddings.
 *
 * These options are deliberately nested so the default application contract
 * remains semantic. They are available for injected streams, lifecycle
 * ownership, and route evidence while the package is not a public release.
 */
export interface SytuiAdvancedAppOptions {
  readonly environment?: SytuiTerminalEnvironment;
  readonly input?: SytuiInputStream;
  /** `borrowed` leaves caller-managed stdin flow untouched; `owned` is the default. */
  readonly inputOwnership?: StdioInputOwnership;
  /** Request application mouse reports or preserve terminal text selection. */
  readonly mouseCapture?: SytuiMouseCapturePolicy;
  readonly output?: SytuiOutputStream;
  /** Select which terminal region the application owns. */
  readonly screenMode?: ScreenMode;
  /**
   * Footer rows when `screenMode` is `split-footer`. `"auto"` makes the footer follow the height of
   * the app's content, from one row up to `footerMaxHeight` or the terminal height.
   */
  readonly footerHeight?: number | "auto";
  /** Cap for `footerHeight: "auto"`, in rows. Default: the terminal height. */
  readonly footerMaxHeight?: number;
  /**
   * What a split footer does with the scrollback it already wrote when the terminal width changes.
   * `"preserve"` (default) leaves the rows as the terminal reflowed them. `"rebuild"` clears the
   * screen and scrollback and writes the most recent `<Scrollback>` items again at the new width;
   * a height-only change never rebuilds.
   */
  readonly resizeScrollback?: "preserve" | "rebuild";
  /** Items a `"rebuild"` keeps and replays; older ones stay cleared. Default: 500. */
  readonly resizeScrollbackLimit?: number;
  /** Route configured output writes through split-footer capture. */
  readonly externalOutputMode?: ExternalOutputMode;
  /** Treat custom streams as remote unless explicitly disabled. */
  readonly remote?: boolean;
  /**
   * Borrow a live native session, or provide a one-shot factory whose result
   * is owned and disposed by the application. Injected sessions own terminal
   * modes and native frame output; the Node host still owns injected stream
   * reads, resize delivery, listeners, signals, and cleanup. The app disposes
   * only a factory-created session; callers must dispose borrowed sessions
   * after app close to restore their native modes. Omitted uses the host-writer
   * headless path.
   */
  readonly nativeSession?: SytuiNativeSessionInjection;
  readonly rawMode?: boolean;
  readonly surfaceId?: string;
  /** Observe bounded input receipts without owning the terminal lifecycle. */
  readonly onRead?: (receipt: SytuiInputReadReceipt) => void;
  readonly interrupts?: SytuiInterruptOptions;
  readonly resourceProfile?: SytuiResourceProfile;
}

/** Public lifecycle state for one high-level terminal application. */
export type SytuiAppState = "active" | "closed" | "closing" | "failed" | "new" | "opening";

/** Snapshot of application lifecycle and frame progress. */
export interface SytuiAppSnapshot {
  readonly frameId: string | null;
  readonly framesWritten: number;
  readonly inputEvents: number;
  readonly state: SytuiAppState;
}

/** Read result delivered to the optional high-level input observer. */
export interface SytuiInputReadReceipt {
  readonly error: unknown;
  readonly events: readonly PublicTypes.SytuiInputEvent[];
  readonly outcome: "eof" | "events" | "unavailable";
}

/** Public write result; session and writer receipts remain host-owned. */
export interface SytuiWriteReceipt {
  readonly probeError: unknown;
  readonly probeReadiness: "failed" | "not-requested" | "quarantined" | "ready";
}

/** A teardown issue reported by a high-level close. */
export interface SytuiCloseIssue {
  readonly error: unknown;
  readonly outcome: "failed" | "uncertain";
  readonly stage: "handle" | "probes" | "session";
}

/** One teardown step reported by a high-level close. */
export interface SytuiCloseStep {
  readonly outcome: "completed" | "failed" | "skipped" | "uncertain";
  readonly stage: "handle" | "probes" | "session";
}

/** Public close report; terminal implementation details stay private. */
export interface SytuiCloseReport {
  readonly finishedAtMs: number | null;
  readonly issues: readonly SytuiCloseIssue[];
  readonly outcome: "closed" | "failed" | "uncertain";
  readonly startedAtMs: number | null;
  readonly steps: readonly SytuiCloseStep[];
}

/** One bounded step through the high-level input and render lifecycle. */
export interface SytuiStepReceipt {
  readonly events: readonly SytuiInteractionReceipt[];
  readonly input: SytuiInputReadReceipt;
  readonly output: SytuiWriteReceipt | null;
  readonly outcome: "eof" | "events" | "unavailable";
}

/** Completion receipt returned by the high-level application runner. */
export interface SytuiRunReceipt {
  readonly close: SytuiCloseReport;
  readonly error: unknown;
  readonly framesWritten: number;
  readonly inputEvents: number;
  /** The signal that requested closure, when a signal path ended the run. */
  readonly signal: SytuiRunSignal | null;
  readonly outcome: SytuiRunOutcome;
  readonly steps: number;
}

/** Render lifecycle phase visible to a high-level render root. */
export type SytuiRenderReason = "initial" | "input" | "refresh";

/** Context supplied to a high-level render root. */
export interface SytuiRenderContext {
  readonly events: readonly SytuiInteractionReceipt[];
  readonly interaction: SytuiInteractionSnapshot;
  /** Prior Rust-applied scroll geometry for one canonical public decimal node id. */
  readonly measuredScrollFor?: PublicTypes.SytuiMeasuredScrollLookup;
  readonly previousFrame: PublicTypes.SytuiCellFrame | null;
  readonly reason: SytuiRenderReason;
  /** Width and height exposed to the renderer for the selected screen mode. */
  readonly width?: number;
  readonly height?: number;
  /** Complete terminal dimensions, distinct from the render region. */
  readonly terminalWidth?: number;
  readonly terminalHeight?: number;
}

/** Common lifecycle callbacks shared by framed and native-only output. */
interface SytuiRenderOutputLifecycle {
  readonly artifacts?: SytuiInteractionArtifacts;
  readonly reuseArtifacts?: true;
  /** Internal: the frame's native mutations from a direct React root. */
  readonly direct?: DirectFramePayload;
  /** Stage the rendered root after interaction validation and before its write. */
  readonly onPrepare?: () => void;
  /** Discard a staged root when its terminal write or publication fails. */
  readonly onAbort?: () => void;
  readonly onCommit?: () => void;
}

/** Output accepted from a high-level render root when a frame is available. */
export type SytuiFramedRenderOutput = SytuiRenderOutputLifecycle &
  Readonly<{
    readonly frame: PublicTypes.SytuiCellFrame;
    readonly nativeOnly?: false;
  }>;

/** Semantic output whose visual frame is produced by the native bridge. */
export type SytuiNativeOnlyRenderOutput = SytuiRenderOutputLifecycle &
  Readonly<{
    readonly frame?: never;
    /** Numeric identity carried through native output correlation. */
    readonly nativeFrameId: string;
    readonly nativeOnly: true;
  }>;

export type SytuiRenderOutput = SytuiFramedRenderOutput | SytuiNativeOnlyRenderOutput;

/** Evidence passed to `onRenderFeedbackLoop` when a render keeps asking for its own next frame. */
export interface SytuiRenderFeedbackLoop {
  /** Frames in a row whose render invalidated the source before it finished. */
  readonly consecutiveFrames: number;
}

/** One element carrying a `data-testid`, as the committed frame placed it. */
export interface SytuiFrameNode {
  /** Scene node id; the `id` of the matching accessibility node, when the element publishes one. */
  readonly id: string;
  /** The element's `data-testid`. */
  readonly testId: string;
  /** Accessibility role, or null when the element publishes no accessibility node (no role and no name). */
  readonly role: PublicTypes.SytuiAccessibilityNode["role"] | null;
  readonly name: string | null;
  /** Accessibility state; null with `role`. */
  readonly state: PublicTypes.SytuiAccessibilityNode["state"] | null;
  /** The visible cells on the surface, clipped by scroll owners; null when nothing of it is visible. */
  readonly bounds: PublicTypes.SytuiInteractionRect | null;
  readonly focused: boolean;
  /** The pointer is over the element or a descendant of it, like CSS `:hover`. */
  readonly hovered: boolean;
}

/** What the application sees of one committed frame. */
export interface SytuiFrameAccessibility {
  /** Scene revision of the committed frame; grows with every commit. */
  readonly revision: string;
  readonly columns: number;
  readonly rows: number;
  readonly focusedNodeId: string | null;
  /** The node the pointer is over, null when it is outside the surface or over nothing targetable. */
  readonly hoveredNodeId: string | null;
  /** The frame's whole accessibility snapshot, as `app.interaction.artifacts.accessibility`. */
  readonly accessibility: PublicTypes.SytuiAccessibilitySnapshot;
  /** Every placed element with a `data-testid`, in scene order. */
  readonly nodes: readonly SytuiFrameNode[];
}

/** Explicit high-level options for the standard SyTUI application facade. */
export interface SytuiAppOptions {
  /**
   * Called after every committed frame with its accessibility snapshot and the placed elements
   * that carry a `data-testid`, for end-to-end tests and tooling. Absent means no work is done
   * per frame. An exception thrown here is ignored.
   */
  readonly onFrameAccessibility?: (frame: SytuiFrameAccessibility) => void;
  /** Optional application commands compiled through the host interaction registry. */
  readonly keymap?: PublicTypes.SytuiKeymapInput | PublicTypes.SytuiCompiledKeymap;
  /** Bounded compiler controls used when `keymap` is an authored definition. */
  readonly keymapOptions?: PublicTypes.SytuiKeymapCompileOptions;
  /** Optional semantic host integration controls for private incubation use. */
  readonly advanced?: SytuiAdvancedAppOptions;
  /** Callback-only interaction customization; registry construction stays internal. */
  readonly interactionOptions?: SytuiInteractionOptions;
  /** Semantic command handlers or a commit-owned registry shared by keyboard and pointer routes. */
  readonly actions?: SytuiActionHandlers | UIActionRegistry;
  /** Missing action handlers fail by default; opt in to unmanaged commands. */
  readonly actionPolicy?: SytuiActionPolicy;
  /** Optional controller bridge for the focused public `<Input>`. */
  readonly inputBinding?: SytuiInputBinding;
  /** Multiple independently-owned public inputs keyed by numeric scene node ID. */
  readonly inputBindings?: readonly SytuiInputBinding[];
  /** Optional caller-owned renderer-wide text selection controller. */
  readonly textSelection?: TextSelectionController;
  readonly render?: SytuiRenderOptions;
  /** Declarative theme and semantic glyph registry used by the canonical renderer. */
  readonly theme?: PublicTypes.SytuiTheme;
  /** Style capabilities and terminal preferences applied to every rendered frame. */
  readonly styleEnvironment?: PublicTypes.StyleEnvironment;
  /**
   * Called once when a render keeps requesting its own next frame (a render
   * feedback loop), so development builds can surface the cause. Absent means the
   * loop is not reported.
   */
  readonly onRenderFeedbackLoop?: (loop: SytuiRenderFeedbackLoop) => void;
}

/** The lifecycle surface returned by the high-level facade. */
export interface SytuiApp<State> {
  /** @internal Keeps the state parameter attached without exposing source state. */
  readonly [SYTUI_APP_STATE]?: State;
  readonly snapshot: SytuiAppSnapshot;
  readonly interaction: SytuiInteraction;
  readonly textSelection?: TextSelectionController;
  /** Route-scoped terminal evidence; unknown never implies support. */
  readonly capabilities: SytuiCapabilityInspection;
  /** Terminal clipboard, available on a physical native terminal. */
  readonly clipboard: SytuiClipboard;
  /** Desktop notification through the terminal, available on a physical native terminal. */
  readonly notify: SytuiNotify;
  /** Terminal window title, available on a physical native terminal; `null` restores the person's own. */
  readonly terminalTitle: SytuiTerminalTitle;
  /** The application keymap published alongside scene bindings: the one set last. */
  readonly keymap: PublicTypes.SytuiCompiledKeymap | null;
  /**
   * Replace the application keymap without restarting: keys route with it from the next commit,
   * which this requests; keys handled before that use the previous one. An authored keymap compiles
   * with the app's `keymapOptions`; `null` clears it. Throws when it does not compile, or when its
   * `timeoutMs` or `transportTimeoutMs` differ from those of the keymap the app started with (they
   * are fixed at start, so an app started without a keymap accepts only `null`).
   */
  setKeymap(keymap: PublicTypes.SytuiKeymapInput | PublicTypes.SytuiCompiledKeymap | null): void;
  readonly styleEnvironment: Readonly<PublicTypes.StyleEnvironment>;
  /** Last source or facade lifecycle failure observed without an awaiter. */
  readonly lastError: unknown;
  start(): Promise<SytuiAppSnapshot>;
  step(): Promise<SytuiStepReceipt>;
  run(): Promise<SytuiRunReceipt>;
  close(): Promise<SytuiCloseReport>;
  invalidate(): Promise<SytuiWriteReceipt | null>;
  /**
   * Join rendering and native input completion. Native input callbacks cannot
   * join themselves: use invalidate for repaint and await whenIdle outside the callback.
   */
  whenIdle(): Promise<void>;
  /** Close the terminal and restore owned input/mode/listener state. */
  dispose(): Promise<SytuiCloseReport>;
  /**
   * Restore the terminal and stop the process as SIGTSTP would; a continue
   * re-enters and repaints in full. Throws unless `interrupts.jobControl` is
   * true, and always on Windows.
   */
  suspend(): void;
}

export type SytuiRenderRoot = (
  root: PublicTypes.UIElement,
  context: SytuiRenderContext,
) => SytuiRenderOutput;
