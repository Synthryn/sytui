import type { DirectFramePayload } from "./host-source.ts";
import type * as PublicTypes from "./public-types.ts";
import type { NativeSessionHandle } from "./host/index.ts";
import type { UIActionRegistry } from "./jsx/index.ts";
import type { SytuiActionHandlers, SytuiActionPolicy, SytuiInputBinding } from "./input-binding.ts";
import type {
  SytuiCapabilityInspection,
  SytuiClipboard,
  SytuiNotify,
  SytuiProgramStatusSupport,
  SytuiTerminalProgress,
  SytuiTerminalColorsRead,
  SytuiTerminalTitle,
  SytuiWriteSequence,
} from "./capabilities.ts";
import type { TextSelectionController } from "./controllers/index.ts";

declare const SYTUI_APP_STATE: unique symbol;

export interface SytuiTerminalDimensions {
  readonly columns: number;
  readonly rows: number;
}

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

export type ScreenMode = "alternate-screen" | "main-screen" | "split-footer";

export type ExternalOutputMode = "capture-stdout" | "passthrough";

export const DEFAULT_FOOTER_HEIGHT = 12;

export type SytuiRunSignal = SytuiProcessSignal | "interrupt" | "terminate";

export type SytuiRunOutcome = "closed" | "eof" | "terminated" | "unavailable";

export type SytuiSignalPolicy = "owned" | "caller";

export interface SytuiJobControlHooks {
  on(signal: SytuiJobControlSignal, listener: () => void): unknown;
  removeListener(signal: SytuiJobControlSignal, listener: () => void): unknown;
}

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
   * Restore the terminal and end the run on an uncaught error or unhandled rejection. On by
   * default, also with `enabled: false`; `false` or `signalPolicy: "caller"` leaves them to you.
   */
  readonly failures?: boolean;
  /**
   * Reacquire terminal modes and repaint around POSIX job-control signals.
   * An explicit `true` works with `enabled: false` and enables `app.suspend()`.
   */
  readonly jobControl?: boolean;
  /** Optional stop callback used by an embedding process boundary. */
  readonly jobControlStop?: () => void;
  /** Explicit SIGTSTP/SIGCONT boundary; never inferred from process hooks. */
  readonly jobControlSource?: SytuiJobControlHooks;
  /**
   * Leave process signal ownership with the caller for this high-level run. The default for an app
   * that is not on the terminal of the process.
   */
  readonly signalPolicy?: SytuiSignalPolicy;
  /** Inject process hooks for tests or an embedding runtime. */
  readonly process?: SytuiProcessHooks;
}

export interface SytuiInteractionSnapshot {
  readonly focusedNodeId: bigint | null;
  readonly terminalFocused: boolean;
  readonly viewport: SytuiTerminalDimensions | null;
  /** Live prefix progress and overlap metadata for composite key routes. */
  readonly keySequence?: PublicTypes.SytuiKeySequenceProgress | null;
}

export type SytuiInteractionRoute =
  | "focus"
  | "error"
  | "ignored"
  | "keyboard"
  | "paste"
  | "pointer"
  | "resize"
  | "text";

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

/** Host integration for embedders and tests, nested so the default options stay semantic. */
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
   * Where a split footer starts: at the `"bottom"` of the screen (default), or under the shell
   * prompt at the `"cursor"`.
   */
  readonly footerAnchor?: "bottom" | "cursor";
  /**
   * Whether the footer stays on screen when a split-footer app exits (`"keep"`, default, painted
   * once without selection) or is erased (`"clear"`).
   */
  readonly exitFooter?: "keep" | "clear";
  /**
   * Send the OSC 133 marks of `<Scrollback mark>` and the working directory (OSC 7) in
   * split-footer. Default: true. An app that is not on the terminal of the process starts without a
   * directory; `useApp().setWorkingDirectory` names one.
   */
  readonly shellIntegration?: boolean;
  /**
   * What a split footer does with the scrollback it already wrote when the terminal width changes.
   * `"preserve"` (default) leaves the rows as the terminal reflowed them. `"rebuild"` writes the
   * most recent `<Scrollback>` items again at the new width. Where not all of them are still on
   * screen it clears the screen and scrollback first, with what stood there before the app
   * started; a height-only change never rebuilds.
   */
  readonly resizeScrollback?: "preserve" | "rebuild";
  /** Items a `"rebuild"` keeps and replays; older ones stay cleared. Default: 500. */
  readonly resizeScrollbackLimit?: number;
  /** Route configured output writes through split-footer capture. */
  readonly externalOutputMode?: ExternalOutputMode;
  /**
   * Treat custom streams as remote unless explicitly disabled. An app with neither the input nor the
   * output of the process uses no clipboard program, tmux, browser, signal or variable of this
   * machine. Streams opened on the terminal the process was started on are recognised;
   * `false` says that wrapped ones lead there.
   */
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

export type SytuiAppState = "active" | "closed" | "closing" | "failed" | "new" | "opening";

export interface SytuiAppSnapshot {
  readonly frameId: string | null;
  readonly framesWritten: number;
  readonly inputEvents: number;
  readonly state: SytuiAppState;
}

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

export interface SytuiCloseIssue {
  readonly error: unknown;
  readonly outcome: "failed" | "uncertain";
  readonly stage: "handle" | "probes" | "session";
}

export interface SytuiCloseStep {
  readonly outcome: "completed" | "failed" | "skipped" | "uncertain";
  readonly stage: "handle" | "probes" | "session";
}

export interface SytuiCloseReport {
  readonly finishedAtMs: number | null;
  readonly issues: readonly SytuiCloseIssue[];
  readonly outcome: "closed" | "failed" | "uncertain";
  readonly startedAtMs: number | null;
  readonly steps: readonly SytuiCloseStep[];
}

export interface SytuiStepReceipt {
  readonly events: readonly SytuiInteractionReceipt[];
  readonly input: SytuiInputReadReceipt;
  readonly output: SytuiWriteReceipt | null;
  readonly outcome: "eof" | "events" | "unavailable";
}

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

export type SytuiRenderReason = "initial" | "input" | "refresh";

export interface SytuiRenderContext {
  readonly events: readonly SytuiInteractionReceipt[];
  readonly interaction: SytuiInteractionSnapshot;
  readonly previousFrame: PublicTypes.SytuiCellFrame | null;
  readonly reason: SytuiRenderReason;
  /** Width and height exposed to the renderer for the selected screen mode. */
  readonly width?: number;
  readonly height?: number;
  /** Complete terminal dimensions, distinct from the render region. */
  readonly terminalWidth?: number;
  readonly terminalHeight?: number;
}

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
  /** The border box on the surface as laid out, also where it is scrolled or clipped out of view. */
  readonly rect: PublicTypes.SytuiInteractionRect;
  /** The box inside the border and padding, as laid out. */
  readonly contentRect: PublicTypes.SytuiInteractionRect;
  /**
   * The border box in device pixels from the top left of the surface, as `layout: "pixels"` draws
   * it; null where layout is in cells.
   */
  readonly pixelRect: Readonly<{ x: number; y: number; width: number; height: number }> | null;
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
  /**
   * The frame's whole accessibility snapshot, as `app.interaction.artifacts.accessibility`, with
   * the `bounds` of every node that is visible.
   */
  readonly accessibility: PublicTypes.SytuiAccessibilitySnapshot;
  /** Every placed element with a `data-testid`, in scene order. */
  readonly nodes: readonly SytuiFrameNode[];
}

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
  readonly advanced?: SytuiAdvancedAppOptions;
  /** Callback-only interaction customization; registry construction stays internal. */
  readonly interactionOptions?: SytuiInteractionOptions;
  /** Semantic command handlers or a commit-owned registry shared by keyboard and pointer routes. */
  readonly actions?: SytuiActionHandlers | UIActionRegistry;
  /** A command without a handler is logged by default; `"allow-unmanaged"` ignores it. */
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
  /**
   * Writes the app's own OSC strings in order with frames, available on a physical native terminal.
   * During `withTerminal` the bytes wait until the terminal is back.
   */
  readonly writeSequence: SytuiWriteSequence;
  /** Asks whether the terminal keeps program status (`OSC 7501`); `false` without a physical native terminal. */
  readonly programStatusSupport: SytuiProgramStatusSupport;
  /** Progress on the terminal's tab or taskbar, on a physical native terminal; `null` removes it. */
  readonly terminalProgress: SytuiTerminalProgress;
  /** The terminal's own colours, asked at each call; null when it cannot be asked or is silent. */
  readonly terminalColors: SytuiTerminalColorsRead;
  /** The application keymap published alongside scene bindings: the one set last. */
  readonly keymap: PublicTypes.SytuiCompiledKeymap | null;
  /**
   * Replace the application keymap without restarting: keys route with it from the next commit,
   * which this requests; keys handled before that use the previous one. An authored keymap compiles
   * with the app's `keymapOptions`; `null` clears it. Throws when it does not compile. Its
   * `timeoutMs` applies at once; the parser keeps the `transportTimeoutMs` the app started with.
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
   * Resolves once every change made and all input received by the call is handled and on the
   * screen, and so is what showing it asks for at once, such as a layout that answers a measured
   * size. Later changes are not waited for, so it also resolves while an app keeps drawing. Native
   * input callbacks cannot join themselves: use invalidate for repaint and await whenIdle outside
   * the callback.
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
  /**
   * Set the terminal's modes again and draw the whole screen, images included: for a screen another
   * program wrote over, or a terminal that was attached again. Ctrl+L does this when no handler
   * takes the key. Calls close together share one repaint.
   */
  repaint(): void;
  /**
   * Give the terminal to another program, such as an editor or a pager, and take it back when `work`
   * settles: the app leaves the screen, reads no input and draws nothing until then, then takes a
   * new window size and draws everything again, images included. Settles as `work` does. Ctrl+C
   * reaches the other program only. Rejects with `SytuiAppError` before the app has started, once it
   * is closing, during another call, and where the app has no terminal to lend (headless, Windows).
   */
  withTerminal<Result>(work: () => Promise<Result> | Result): Promise<Result>;
  /**
   * `false` hands the mouse back to the terminal, so its own selection works; `true` takes it
   * again. Paste and keys are unaffected, and suspend and resume keep the choice. Calling it
   * before the app starts holds from the start. Does nothing where the app reports no mouse.
   */
  setMouseReporting(reporting: boolean): void;
}

export type SytuiRenderRoot = (
  root: PublicTypes.UIElement,
  context: SytuiRenderContext,
) => SytuiRenderOutput;
