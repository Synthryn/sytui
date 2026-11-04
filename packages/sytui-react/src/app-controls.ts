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
}

/** Compatibility aliases for consumers that name the terminal capability domain explicitly. */
export type SytuiTerminalCapability = SytuiCapabilityRecord;
export type SytuiTerminalCapabilityState = SytuiCapabilityState;
export type SytuiTerminalCapabilitySnapshot = SytuiCapabilitySnapshot;
export type SytuiTerminalCapabilities = SytuiCapabilityInspection;

/**
 * Outcome of one clipboard write. OSC 52 has no reply, so acceptance by the
 * terminal is never confirmed. `osc52-tmux` means the route is tmux and the
 * sequence was wrapped in a DCS passthrough, which tmux forwards only with
 * `allow-passthrough` enabled.
 */
export type SytuiClipboardWriteReceipt =
  | Readonly<{
      readonly ok: true;
      readonly transport: "osc52" | "osc52-tmux";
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
  write(text: string): Promise<SytuiClipboardWriteReceipt>;
}
