/** Terminal capability and clipboard contracts that `useCapabilities` and `useClipboard` return. `sytui` re-exports them. */

export type SytuiCapabilityState = "disabled" | "observed" | "unknown" | "unsupported";

export type SytuiCapabilityRecognition = "confirmed" | "unknown";

export type SytuiCapabilityModeState = "disabled" | "enabled" | "unknown";

export type SytuiCapabilitySource =
  | "configuration"
  | "environment"
  | "probe"
  | "route-observation"
  | "user";

export type SytuiCapabilityContactPolicy = "single-primary";

export interface SytuiCapabilityRecord {
  readonly feature: string;
  readonly state: SytuiCapabilityState;
  readonly route: string;
  readonly routeGeneration: string;
  readonly epoch: string;
  readonly source: SytuiCapabilitySource;
  readonly observedAt: string;
  readonly recognition: SytuiCapabilityRecognition;
  readonly modeState: SytuiCapabilityModeState;
  readonly immediatePeer: string | null;
  readonly presentationObservation: boolean;
  readonly conflict: boolean;
  /** Mouse input is admitted as one primary contact at a time. */
  readonly contactPolicy: SytuiCapabilityContactPolicy | null;
}

export interface SytuiCapabilitySnapshot {
  readonly route: string;
  readonly routeGeneration: string;
  readonly epoch: string;
  readonly records: readonly SytuiCapabilityRecord[];
  /** Canonical evidence spelling for callers that only need support state. */
  readonly evidence: readonly SytuiCapabilityEvidence[];
  readonly quarantinedObservations: number;
}

export interface SytuiCapabilityEvidence {
  readonly feature: string;
  readonly state: SytuiCapabilityState;
  readonly source: SytuiCapabilitySource;
  readonly routeGeneration: string;
  readonly recognition: SytuiCapabilityRecognition;
  readonly conflict: boolean;
}

export interface SytuiPointerCapability {
  readonly feature: "mouse";
  readonly state: SytuiCapabilityState;
  readonly contactPolicy: SytuiCapabilityContactPolicy;
  readonly record: SytuiCapabilityRecord;
}

export interface SytuiCapabilityInspection {
  /** The latest immutable evidence, including route and generation identity. */
  readonly snapshot: SytuiCapabilitySnapshot;
  /** The pointer contract is explicit even before mouse evidence is reported. */
  readonly pointer: SytuiPointerCapability;
  /** Return the latest record, or an unknown fallback for an unreported feature. */
  get(feature: string): SytuiCapabilityRecord;
  /** Check whether the feature has observed evidence without treating unknown as support. */
  supports(feature: string): boolean;
  /** Call `listener` after the evidence changes, such as a probe reply landing; returns the unsubscribe. */
  readonly subscribe: (listener: () => void) => () => void;
}

/** Which selection an OSC 52 write fills: the system clipboard, or the X11 primary selection where there is one. */
export type SytuiClipboardTarget = "clipboard" | "primary";

export interface SytuiClipboardWriteOptions {
  /** Default `clipboard`. */
  readonly target?: SytuiClipboardTarget;
}

/**
 * Outcome of one clipboard write. OSC 52 has no reply, so acceptance by the
 * terminal is never confirmed. `osc52-tmux` and `osc52-screen` mean the route is
 * that multiplexer and the sequence was wrapped in a DCS passthrough, which tmux
 * forwards only with `allow-passthrough` enabled.
 */
export type SytuiClipboardWriteReceipt =
  | Readonly<{
      readonly ok: true;
      readonly transport: "osc52" | "osc52-screen" | "osc52-tmux";
      readonly acceptance: "unconfirmed";
    }>
  | Readonly<{
      readonly ok: false;
      readonly code: "SYTUI_CLIPBOARD_UNAVAILABLE" | "SYTUI_CLIPBOARD_WRITE_FAILED";
      readonly message: string;
    }>;

/** Clipboard writes through the terminal, serialized with rendered frames. */
export interface SytuiClipboard {
  /** Write text to the system clipboard with OSC 52 after the frames queued before it. */
  write(text: string, options?: SytuiClipboardWriteOptions): Promise<SytuiClipboardWriteReceipt>;
}

/** The desktop-notification sequences a terminal may understand. */
export type SytuiNotificationRoute = "osc777" | "osc9" | "osc99";

/**
 * Which notification sequence `notify` uses: `auto` picks the one the detected terminal reads,
 * a route forces it, `off` emits nothing.
 */
export type SytuiNotificationSetting = SytuiNotificationRoute | "auto" | "off";

export type SytuiNotificationUrgency = "critical" | "low" | "normal";

export interface SytuiNotifyOptions {
  /** One line; control characters become spaces. At most 256 characters. */
  readonly title: string;
  /** Optional detail, at most 4096 characters. */
  readonly body?: string;
  /** Default `normal`. Only the Kitty notification protocol (`osc99`) carries it. */
  readonly urgency?: SytuiNotificationUrgency;
  /** Identifies the notification to the terminal (letters, digits and `_+.-`). Default: a counter. */
  readonly id?: string;
  /** Overrides the `notifications` setting for this call. */
  readonly route?: SytuiNotificationSetting;
}

/**
 * Outcome of one notification. `emitted` means the sequence was written to the terminal, not that
 * the terminal showed it: none of the sequences has a reply. `wrap` names the multiplexer passthrough
 * the sequence went through.
 */
export type SytuiNotifyReceipt =
  | Readonly<{
      readonly emitted: true;
      readonly route: SytuiNotificationRoute;
      readonly wrap: "screen" | "tmux" | null;
      readonly acceptance: "unconfirmed";
    }>
  | Readonly<{
      readonly emitted: false;
      readonly reason: "disabled" | "failed" | "invalid" | "unavailable" | "unsupported";
      readonly message: string;
    }>;

/** Desktop notification through the terminal, serialized with rendered frames. */
export type SytuiNotify = (options: SytuiNotifyOptions) => Promise<SytuiNotifyReceipt>;

/** Terminal environment detection that `useEnvironment` and `detectEnvironment` return. */

/**
 * How sure a detection is:
 * - `observed`: the terminal reported it (probe reply or live behaviour recorded in the capability ledger);
 * - `declared`: an environment variable names exactly this value, such as `TMUX` or `KITTY_WINDOW_ID`;
 * - `inferred`: derived from other evidence (`TERM`, a per-terminal capability table, a marker that a
 *   multiplexer or an SSH hop may have carried over from another terminal, or the absence of markers);
 * - `unknown`: no evidence; the value is the safe default.
 */
export type SytuiConfidence = "declared" | "inferred" | "observed" | "unknown";

/** One detected fact with the evidence that produced it. */
export interface SytuiDetection<Value> {
  readonly value: Value;
  readonly confidence: SytuiConfidence;
  /** What the value came from, such as `SSH_TTY`, `TERM=xterm-kitty` or `capability: images`. */
  readonly source: string;
}

export type SytuiMultiplexer = "cmux" | "herdr" | "rex" | "screen" | "tmux" | "zellij";

export type SytuiTerminalName =
  | "alacritty"
  | "apple"
  | "foot"
  | "ghostty"
  | "iterm"
  | "kitty"
  | "konsole"
  | "unknown"
  | "vscode"
  | "vte"
  | "wezterm"
  | "windows-terminal";

/** How the native session reaches the terminal: the graphics route it selects. */
export type SytuiGraphicsRoute =
  | "cell-override"
  | "direct"
  | "mosh"
  | "multiplexer"
  | "ssh"
  | "tmux-kitty";

/** What `useEnvironment()` returns. Every field carries its own confidence and source. */
export interface SytuiEnvironment {
  /** Whether the process was reached over SSH (`SSH_TTY`, `SSH_CONNECTION` or `SSH_CLIENT`). */
  readonly ssh: SytuiDetection<boolean>;
  /** Whether the session runs under Mosh, which drops clipboard and notification sequences. */
  readonly mosh: SytuiDetection<boolean>;
  /** The innermost multiplexer or terminal host, or `null` when none is marked. */
  readonly multiplexer: SytuiDetection<SytuiMultiplexer | null>;
  /** The terminal emulator; behind a multiplexer or SSH its markers may be stale. */
  readonly terminal: SytuiDetection<SytuiTerminalName>;
  readonly graphics: {
    /** `kitty` paints rich surfaces as Kitty graphics; `cell` lowers them to terminal cells. */
    readonly renderer: SytuiDetection<"cell" | "kitty" | "unknown">;
    readonly route: SytuiDetection<SytuiGraphicsRoute>;
  };
  /** The keyboard protocol the terminal speaks; no probe reply reaches TypeScript, so this is inferred. */
  readonly keyboardProtocol: SytuiDetection<"kitty" | "legacy" | "unknown">;
  /**
   * Whether Super/Cmd chords reach the app: `unbound-only` means the terminal delivers them through
   * the Kitty keyboard protocol except for chords it binds itself (Cmd+C, Cmd+V, Cmd+T on macOS).
   */
  readonly superKey: SytuiDetection<"unavailable" | "unbound-only" | "unknown">;
  /** Whether an OSC 52 clipboard write is expected to reach the system clipboard. */
  readonly clipboard: SytuiDetection<"osc52" | "unavailable" | "unknown">;
  /** The desktop-notification sequence the terminal understands; `none` when it has none. */
  readonly notifications: SytuiDetection<"none" | "osc777" | "osc9" | "osc99">;
}
