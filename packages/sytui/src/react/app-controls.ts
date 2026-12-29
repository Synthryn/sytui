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
  /** The records reduced to support state. */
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
 * Outcome of one clipboard write. OSC 52 has no reply, so no write is confirmed. `acceptance` is
 * `expected` where the terminal is known to take writes, and `unconfirmed` where it only may:
 * say "sent to the terminal" then, not "copied". `tmux-buffer` means the text went through
 * `tmux load-buffer -w`: tmux filled its paste buffer and sent the OSC 52 itself, which
 * needs no `allow-passthrough`. `osc52-tmux` and `osc52-screen` mean the route is that
 * multiplexer and the sequence was wrapped in a DCS passthrough, which tmux forwards
 * only with `allow-passthrough` enabled.
 */
export type SytuiClipboardWriteReceipt =
  | Readonly<{
      readonly ok: true;
      readonly transport: "osc52" | "osc52-screen" | "osc52-tmux" | "tmux-buffer";
      readonly acceptance: "expected" | "unconfirmed";
    }>
  | Readonly<{
      readonly ok: false;
      readonly code: "SYTUI_CLIPBOARD_UNAVAILABLE" | "SYTUI_CLIPBOARD_WRITE_FAILED";
      readonly message: string;
    }>;

/** One clipboard entry in one MIME type, as the terminal delivered it. */
export interface SytuiClipboardItem {
  readonly mime: string;
  readonly bytes: Uint8Array;
}

export interface SytuiClipboardReadOptions {
  /** The name the terminal shows when it asks the person for permission. */
  readonly appName?: string;
  /**
   * Where the terminal offers no read, ask a helper program of this machine: `wl-paste`, `xclip`,
   * `pbpaste` or PowerShell. Never used over SSH or Mosh. Default false.
   */
  readonly localHelper?: boolean;
  /**
   * The MIME types to ask for. Default: PNG, JPEG, WebP and GIF images and `text/uri-list`. Text is
   * not asked for by default: a text read names `text/plain`.
   */
  readonly mimeTypes?: readonly string[];
  /** Default `clipboard`. */
  readonly target?: SytuiClipboardTarget;
  /** Most bytes of clipboard data to accept across all items; more fails with `SYTUI_CLIPBOARD_TOO_LARGE`. Default 8 MiB. */
  readonly maxBytes?: number;
  /** Most items to accept. Default 16. */
  readonly maxItems?: number;
  /** Milliseconds to wait for the terminal, including the time it asks the user. Default 15000. */
  readonly timeoutMs?: number;
  /** Milliseconds to wait for the terminal to say it speaks the protocol. Default 750. */
  readonly probeTimeoutMs?: number;
  /** Asked before anything is sent to the terminal; returning false fails with `SYTUI_CLIPBOARD_DENIED`. Without it the terminal's own prompt is the only consent. */
  readonly consent?: (request: {
    readonly mimeTypes: readonly string[];
    readonly target: SytuiClipboardTarget;
  }) => boolean | Promise<boolean>;
}

export type SytuiClipboardReadFailure =
  | "SYTUI_CLIPBOARD_UNAVAILABLE"
  | "SYTUI_CLIPBOARD_UNSUPPORTED"
  | "SYTUI_CLIPBOARD_DENIED"
  | "SYTUI_CLIPBOARD_BUSY"
  | "SYTUI_CLIPBOARD_EMPTY"
  | "SYTUI_CLIPBOARD_TOO_LARGE"
  | "SYTUI_CLIPBOARD_TIMEOUT"
  | "SYTUI_CLIPBOARD_READ_FAILED";

/**
 * Outcome of one clipboard read through the Kitty clipboard protocol (OSC 5522). The bytes travel
 * through the terminal, so a read works over SSH. `-tmux` and `-screen` transports were wrapped in a
 * DCS passthrough.
 */
export type SytuiClipboardReadReceipt =
  | Readonly<{
      readonly ok: true;
      readonly transport: "local-helper" | "osc5522" | "osc5522-screen" | "osc5522-tmux";
      readonly items: readonly SytuiClipboardItem[];
    }>
  | Readonly<{
      readonly ok: false;
      readonly code: SytuiClipboardReadFailure;
      readonly message: string;
    }>;

/** A file the user pasted or dropped: its bytes from the clipboard, or its path. */
export type SytuiReceivedFile =
  | Readonly<{ readonly kind: "bytes"; readonly mime: string; readonly bytes: Uint8Array }>
  | Readonly<{
      readonly kind: "path";
      readonly path: string;
      /** From the extension; `application/octet-stream` when unknown, `inode/directory` for a folder. */
      readonly mime: string;
      /** Whether the path names a file or folder on the machine the app runs on; false for a drop on another machine over SSH. */
      readonly local: boolean;
    }>;

export interface SytuiPasteOptions extends SytuiClipboardReadOptions {
  /** Most paths taken from one paste. Default 32. */
  readonly maxFiles?: number;
}

/**
 * What `receivePaste` found. `paths` are dropped or pasted file paths, `clipboard` is data read
 * through OSC 5522, `text` means the paste was ordinary text and `files` is empty.
 */
export type SytuiPasteReceipt =
  | Readonly<{
      readonly ok: true;
      readonly source: "clipboard" | "paths" | "text";
      readonly files: readonly SytuiReceivedFile[];
    }>
  | Readonly<{
      readonly ok: false;
      readonly code: SytuiClipboardReadFailure;
      readonly message: string;
    }>;

/** Clipboard access through the terminal, serialized with rendered frames. */
export interface SytuiClipboard {
  /** Write text to the system clipboard with OSC 52 after the frames queued before it. */
  write(text: string, options?: SytuiClipboardWriteOptions): Promise<SytuiClipboardWriteReceipt>;
  /**
   * Read clipboard data of any MIME type, images included, with OSC 5522. Asks the terminal whether it
   * speaks the protocol first. Call it from a paste event or an explicit action; the terminal may
   * prompt the user.
   */
  read(options?: SytuiClipboardReadOptions): Promise<SytuiClipboardReadReceipt>;
  /**
   * Turn the text of a paste event into files. File paths (a drag and drop pastes them, quoted or
   * `file://` URLs) that exist on this machine are returned as paths. Paths that do not exist here,
   * such as a drop over SSH, and an empty paste, ask the clipboard (OSC 5522) for the bytes; paths are
   * the fallback when the terminal cannot deliver them.
   */
  receivePaste(text: string, options?: SytuiPasteOptions): Promise<SytuiPasteReceipt>;
}

/** The desktop-notification sequences a terminal may understand, or the bell for one that has none. */
export type SytuiNotificationRoute = "bell" | "osc777" | "osc9" | "osc99";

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
  /** Whether the bell may ring, at most once a second. Default: the `bell` setting, else true. */
  readonly bell?: boolean;
  /** The application's name, shown by the Kitty notification protocol (`osc99`) only. */
  readonly appName?: string;
  /**
   * Send even while the person is at this window: it reports the focus, or, where no report has
   * come, a key or click arrived in the last ten seconds. Default false.
   */
  readonly always?: boolean;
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
      /** Whether the bell rang: alone, or beside a notification that may not arrive. */
      readonly bell: boolean;
      readonly acceptance: "unconfirmed";
    }>
  | Readonly<{
      readonly emitted: false;
      readonly reason:
        | "disabled"
        | "failed"
        | "focused"
        | "invalid"
        | "rate-limited"
        | "unavailable"
        | "unsupported";
      readonly message: string;
    }>;

/** Desktop notification through the terminal, serialized with rendered frames. */
export type SytuiNotify = (options: SytuiNotifyOptions) => Promise<SytuiNotifyReceipt>;

/**
 * Outcome of one terminal-title write. `set` means the sequence was written, not that the
 * terminal changed its title: the sequence has no reply.
 */
export type SytuiTerminalTitleReceipt =
  | Readonly<{ readonly set: true }>
  | Readonly<{
      readonly set: false;
      readonly reason: "failed" | "invalid" | "unavailable";
      readonly message: string;
    }>;

/**
 * Sets the terminal window or tab title (`OSC 2`). Control characters are removed; a title over
 * 256 characters is refused as `invalid`. The first title saves the person's own on the terminal's
 * title stack; `null` restores it, as does closing the app. Never wrapped for tmux or screen,
 * which read `OSC 2` as the pane title.
 */
export type SytuiTerminalTitle = (title: string | null) => Promise<SytuiTerminalTitleReceipt>;

/**
 * Progress as `<progress>` has it: `value` of `max` (default 1), indeterminate without a `value`.
 * `state` colours a determinate bar.
 */
export interface SytuiProgress {
  readonly value?: number;
  readonly max?: number;
  readonly state?: "error" | "normal" | "paused";
}

export type SytuiTerminalProgressReceipt =
  | Readonly<{ readonly set: true }>
  | Readonly<{
      readonly set: false;
      readonly reason: "failed" | "invalid" | "unavailable" | "unsupported";
      readonly message: string;
    }>;

/**
 * Shows progress on the terminal's tab or taskbar (`OSC 9 ; 4`); `null` removes it, as does closing
 * the app. Only for terminals known to draw it (Ghostty, Windows Terminal, iTerm2 3.6 and newer),
 * since others show a notification instead; anywhere else it is refused as `unsupported`.
 */
export type SytuiTerminalProgress = (
  progress: SytuiProgress | null,
) => Promise<SytuiTerminalProgressReceipt>;

/** Outcome of one `writeSequence`. `written` means the bytes went out, not that the terminal acted on them. */
export type SytuiSequenceReceipt =
  | Readonly<{ readonly written: true }>
  | Readonly<{
      readonly written: false;
      readonly reason: "failed" | "invalid" | "unavailable";
      readonly message: string;
    }>;

/**
 * Writes one or more complete OSC strings, each ended by BEL or ST, bare or in tmux passthrough.
 * The bytes go out as given, in order with rendered frames: nothing is wrapped for a multiplexer
 * and no support is checked. Anything else, and more than 2 MiB, is refused as `invalid`.
 */
export type SytuiWriteSequence = (sequence: string) => Promise<SytuiSequenceReceipt>;

/**
 * Whether the terminal keeps the status programs report with `OSC 7501` (working, done and so on).
 * The first call asks it; later calls share the answer. `false` means it did not answer within
 * 750 ms or could not be asked; an answer that comes later makes the next call `true`. tmux is asked
 * directly; GNU screen and Mosh never are.
 */
export type SytuiProgramStatusSupport = () => Promise<boolean>;

/** The terminal's own colours, as it answered `OSC 10`, `OSC 11` and `OSC 4`. */
export interface SytuiTerminalColors {
  /** Default text colour as `#rrggbb`, or null when not answered. */
  readonly foreground: string | null;
  /** Default background as `#rrggbb`, or null when not answered. */
  readonly background: string | null;
  /** Palette entries 0 to 15 as `#rrggbb`; null when the terminal did not answer all sixteen. */
  readonly palette: readonly string[] | null;
}

/**
 * Asks the terminal for its own colours; every call asks again, and calls made while a question is
 * out share it. Resolves when all is answered, else after 750 ms with what arrived, or `null` when
 * nothing was answered or the terminal could not be asked. tmux is asked directly; GNU screen and
 * Mosh never are.
 */
export type SytuiTerminalColorsRead = () => Promise<SytuiTerminalColors | null>;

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
  | "mlterm"
  | "rex"
  | "rio"
  | "unknown"
  | "vscode"
  | "vte"
  | "warp"
  | "wezterm"
  | "windows-terminal"
  | "xterm"
  | "zed";

/** How the native session reaches the terminal: the graphics route it selects. */
export type SytuiGraphicsRoute =
  | "cell-override"
  | "direct"
  | "mosh"
  | "multiplexer"
  | "ssh"
  | "tmux-kitty";

/** The terminal's own answers to the start-up questions; `null` fields were not answered. */
export interface SytuiTerminalReplies {
  /** Version reply (XTVERSION). */
  readonly version: string | null;
  /** Whether the keyboard-protocol query (`CSI ? u`) was answered. */
  readonly keyboardProtocol: boolean;
  /** DA1 parameters; `4` among them declares Sixel. */
  readonly primaryAttributes: string | null;
  /** DA2 parameters. */
  readonly secondaryAttributes: string | null;
  /** Sixel geometry reply (XTSMGRAPHICS). */
  readonly graphicsAttributes: string | null;
  /** Whether the terminal's background color (OSC 11) is light or dark. */
  readonly colorScheme: "dark" | "light" | null;
}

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
    /**
     * `kitty` paints rich surfaces as Kitty graphics; `cell` lowers them to terminal cells. In a
     * running app this is what its frames are laid out for, so it can change once a proof ends.
     */
    readonly renderer: SytuiDetection<"cell" | "kitty" | "unknown">;
    readonly route: SytuiDetection<SytuiGraphicsRoute>;
  };
  /** The keyboard protocol the terminal speaks; `observed` once it answered the start-up query. */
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
  /** What the detection had to go on, for bug reports. Nothing in it is personal. */
  readonly evidence: {
    readonly variables: Readonly<Record<string, string>>;
    readonly replies: SytuiTerminalReplies | null;
  };
}
