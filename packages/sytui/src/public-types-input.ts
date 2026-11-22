export interface SytuiKeyStroke {
  readonly key: string;
  readonly modifiers?: readonly ("alt" | "control" | "meta" | "shift" | "super")[];
}

/** A bounded phase carried by a semantic pointer command. */
export type SytuiPointerPhase = "cancel" | "move" | "press" | "release" | "wheel";

/** Physical source for a normalized pointer sample. */
export type SytuiPointerDevice = "mouse" | "pen" | "touch" | "trackpad" | "unknown";

/** Contact admission policy carried by a pointer sample. */
export type SytuiPointerContactPolicy = "multi-contact" | "single-primary";

/** Direction of a terminal wheel sample after host normalization. */
export type SytuiPointerWheelDirection = "down" | "left" | "right" | "up";

/** Axis or axes represented by a wheel sample. */
export type SytuiPointerAxis = "both" | "horizontal" | "none" | "vertical";

/** Terminal-native pointer metadata preserved on command invocations. */
export interface SytuiPointerMetadata {
  readonly phase: SytuiPointerPhase;
  readonly column: number;
  readonly row: number;
  readonly deltaColumn: number;
  readonly deltaRow: number;
  readonly modifiers: readonly ("alt" | "control" | "meta" | "shift" | "super")[];
  /** Stable host-assigned identity; legacy callers default to zero. */
  readonly pointerId?: number;
  /** Physical source; legacy callers default to `mouse`. */
  readonly device?: SytuiPointerDevice;
  /** Whether this is the primary contact in the source stream. */
  readonly isPrimary?: boolean;
  /** Number of simultaneously observed contacts, when known. */
  readonly contactCount?: number;
  /** Explicit policy for simultaneous contacts. */
  readonly contactPolicy?: SytuiPointerContactPolicy;
  /** Present for wheel commands after facade normalization. */
  readonly axis?: SytuiPointerAxis;
}

/** Pointer metadata exposed to application action handlers. */
export interface SytuiActionPointerMetadata {
  readonly phase: SytuiPointerPhase;
  readonly x: number;
  readonly y: number;
  readonly dx: number;
  readonly dy: number;
  readonly deltaColumn?: number;
  readonly deltaRow?: number;
  readonly axis?: SytuiPointerAxis;
  readonly modifiers: readonly ("alt" | "control" | "meta" | "shift" | "super")[];
  readonly pointerId?: number;
  readonly device?: SytuiPointerDevice;
  readonly isPrimary?: boolean;
  readonly contactCount?: number;
  readonly contactPolicy?: SytuiPointerContactPolicy;
  readonly wheel?: Readonly<{
    readonly axis: SytuiPointerAxis;
    readonly direction: SytuiPointerWheelDirection;
    readonly delta: number;
    readonly deltaColumn: number;
    readonly deltaRow: number;
  }>;
}

/** Immutable, terminal-safe link facts delivered to an app-owned opener. */
export interface SytuiActionLinkMetadata {
  readonly uri: string;
  readonly display: string;
}

/** Action context delivered by facade-managed semantic action handlers. */
export interface UIActionContext {
  readonly nodeId: string;
  readonly actionId: string;
  readonly commandId: string;
  readonly inputRoute: "keyboard" | "pointer" | "programmatic";
  /** Aborted when the owning application begins teardown. */
  readonly signal?: AbortSignal;
  readonly key?: string;
  readonly modifiers?: readonly ("alt" | "control" | "meta" | "shift" | "super")[];
  readonly sequence?: readonly SytuiKeyStroke[];
  readonly gesture?: "activate" | "context" | "drag" | "scroll";
  readonly button?: "auxiliary" | "primary" | "secondary" | null;
  /** Present only for a current semantic link with a validated URI and label. */
  readonly link?: SytuiActionLinkMetadata;
  /** Coordinates and motion captured with the command-producing pointer receipt. */
  readonly pointer?: SytuiActionPointerMetadata;
}

/** Lifecycle context supplied to asynchronous interaction and action callbacks. */
export interface SytuiInteractionContext {
  readonly signal: AbortSignal;
}

export type UIActionHandler = (
  context: UIActionContext,
  interaction?: SytuiInteractionContext,
) => void | Promise<void>;
export type SytuiInputModifier = "shift" | "alt" | "ctrl" | "meta" | "super" | "hyper";
export type SytuiInputKeyEventType = "press" | "repeat" | "release";
export type SytuiInputStringKind = "osc" | "dcs" | "apc";
/** Native IME phases carried without guessing terminal key sequences. */
export type SytuiInputCompositionPhase = "start" | "update" | "end" | "cancel";
export type SytuiInputSignal =
  | "interrupt"
  | "terminate"
  | "quit"
  | "hangup"
  | "suspend"
  | "window-change";
export type SytuiInputErrorCode =
  | "SYTUI_INPUT_INVALID_TIMESTAMP"
  | "SYTUI_INPUT_MALFORMED_UTF8"
  | "SYTUI_INPUT_MALFORMED_CONTROL"
  | "SYTUI_INPUT_SEQUENCE_TIMEOUT"
  | "SYTUI_INPUT_LIMIT_EXCEEDED"
  | "SYTUI_INPUT_ROUTE_TAIL_QUARANTINED"
  | "SYTUI_INPUT_TRUNCATED";
export interface SytuiInputEventBase {
  readonly routeGeneration: string;
}
export interface SytuiInputKeyEvent extends SytuiInputEventBase {
  readonly type: "key";
  readonly key: string;
  readonly modifiers: readonly SytuiInputModifier[];
  readonly eventType?: SytuiInputKeyEventType;
  readonly shiftedKey?: string;
  readonly baseLayoutKey?: string;
  readonly text?: string;
}
export interface SytuiInputTextEvent extends SytuiInputEventBase {
  readonly type: "text";
  readonly text: string;
  /** Marks native IME text rather than ordinary associated text. */
  readonly composition?: SytuiInputCompositionPhase;
  /** Preedit text, when the host supplies explicit composition metadata. */
  readonly preedit?: string;
  /** UTF-16 caret offset within the preedit, when supplied. */
  readonly compositionCursor?: number;
  /** UTF-16 selected-range start within the preedit, when supplied. */
  readonly selectionStart?: number;
  /** UTF-16 selected-range end within the preedit, when supplied. */
  readonly selectionEnd?: number;
  readonly sourceKeyEvent?: SytuiInputKeyEvent;
}
export interface SytuiInputPasteEvent extends SytuiInputEventBase {
  readonly type: "paste";
  readonly text: string;
}
export interface SytuiInputMouseEvent extends SytuiInputEventBase {
  readonly type: "mouse";
  readonly action: "cancel" | "press" | "release" | "move" | "wheel";
  readonly button: "none" | "primary" | "middle" | "secondary";
  readonly column: number;
  readonly row: number;
  /** Horizontal wheel delta; zero is supplied by the facade for vertical-only wheels. */
  readonly deltaColumn?: -1 | 0 | 1;
  /** Vertical wheel delta; defaults to `delta` for legacy host events. */
  readonly deltaRow?: -1 | 0 | 1;
  /** Derived wheel axis, supplied by the facade callback and receipt boundary. */
  readonly axis?: SytuiPointerAxis;
  readonly delta: -1 | 0 | 1;
  readonly modifiers: readonly SytuiInputModifier[];
  /** Physical source; omitted only on legacy hand-authored events. */
  readonly device?: SytuiPointerDevice;
  /** Stable host-assigned identity; legacy events default to zero. */
  readonly pointerId?: number;
  /** Whether this is the primary contact in the source stream. */
  readonly isPrimary?: boolean;
  /** Number of simultaneous contacts observed by the host. */
  readonly contactCount?: number;
  /** Explicit admission policy for simultaneous contacts. */
  readonly contactPolicy?: SytuiPointerContactPolicy;
}

/** Fully normalized pointer event delivered by a host bridge. */
export type SytuiInputPointerEvent = SytuiInputMouseEvent &
  Readonly<{
    readonly device: SytuiPointerDevice;
    readonly pointerId: number;
    readonly isPrimary: boolean;
    readonly contactCount: number;
    readonly contactPolicy: SytuiPointerContactPolicy;
  }>;
export interface SytuiInputFocusEvent extends SytuiInputEventBase {
  readonly type: "focus";
  readonly focused: boolean;
}
export interface SytuiInputReplyEvent extends SytuiInputEventBase {
  readonly type: "reply";
  readonly kind: SytuiInputStringKind | "csi" | "ss3";
  readonly command: string;
  readonly payload: string;
}
export interface SytuiInputControlEvent extends SytuiInputEventBase {
  readonly type: "control";
  readonly kind: "csi" | "ss3" | SytuiInputStringKind | "c0";
  readonly command: string;
  readonly recognized: boolean;
}
export interface SytuiInputResizeEvent extends SytuiInputEventBase {
  readonly type: "resize";
  readonly columns: number;
  readonly rows: number;
}
export interface SytuiInputSignalEvent extends SytuiInputEventBase {
  readonly type: "signal";
  readonly signal: SytuiInputSignal;
}
export interface SytuiInputEofEvent extends SytuiInputEventBase {
  readonly type: "eof";
}
export interface SytuiInputErrorEvent extends SytuiInputEventBase {
  readonly type: "error";
  readonly code: SytuiInputErrorCode;
  readonly class: "invalid-input" | "resource-limit" | "stale-generation";
  readonly terminalOutcome: "rejected" | "unavailable";
  readonly retryability: "after-correction" | "never";
  readonly expected: readonly string[];
  readonly received: readonly string[];
  readonly remedy: string;
}

/** Lossless, discriminated input events accepted by the facade. */
export type SytuiInputEvent =
  | SytuiInputKeyEvent
  | SytuiInputTextEvent
  | SytuiInputPasteEvent
  | SytuiInputMouseEvent
  | SytuiInputFocusEvent
  | SytuiInputReplyEvent
  | SytuiInputControlEvent
  | SytuiInputResizeEvent
  | SytuiInputSignalEvent
  | SytuiInputEofEvent
  | SytuiInputErrorEvent;
