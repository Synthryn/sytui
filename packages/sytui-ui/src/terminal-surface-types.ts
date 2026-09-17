import type { CellSurface, CellSurfaceFrame, UnicodeProfileId } from "@sytui/core";
import type { SelectionController } from "@sytui/controllers";
import type { CustomSurfaceMountOptions, UICommonProps } from "@sytui/jsx";

/** Child content is retained as a cell surface; it is not SyTUI migration. */
export const TERMINAL_SURFACE_DISCLOSURE =
  "embedded child terminal; rendering remains child-owned and is not migrated or restyled";

/** Neutral protocol label used by the presentation adapter. */
export const TERMINAL_SURFACE_PROTOCOL = "sytui.child-vt/0.1";

/** Child model dimensions are bounded by the Rust child VT contract. */
export const MAX_TERMINAL_SURFACE_COLUMNS = 512;
export const MAX_TERMINAL_SURFACE_ROWS = 512;
export const MAX_TERMINAL_SURFACE_SCROLLBACK_ROWS = 16_384;
export const MAX_TERMINAL_SURFACE_LINE_LENGTH = 16_384;
export const MAX_TERMINAL_SURFACE_INPUT_BYTES = 4 * 1024 * 1024;
export const MAX_TERMINAL_SURFACE_POINTER_CAPTURES = 64;

export type TerminalSurfaceState =
  | "loading"
  | "running"
  | "exited"
  | "failed"
  | "unsupported"
  | "closed";

export type TerminalSurfaceFrame = CellSurfaceFrame;

export interface TerminalSurfacePoint {
  readonly column: number;
  readonly row: number;
}

export interface TerminalSurfaceSelection {
  readonly anchor: TerminalSurfacePoint;
  readonly extent: TerminalSurfacePoint;
}

export interface TerminalSurfaceSize {
  readonly columns: number;
  readonly rows: number;
}

export interface TerminalSurfaceViewport extends TerminalSurfaceSize {
  readonly offsetColumn: number;
  readonly offsetRow: number;
}

/** Host-owned admission callback for a rendered child cell surface. */
export type TerminalSurfaceNativeAdmission = NonNullable<
  CustomSurfaceMountOptions["nativeAdmission"]
>;

export interface TerminalSurfaceSnapshot {
  readonly state: TerminalSurfaceState;
  /** Alias for callers that use status terminology. */
  readonly status: TerminalSurfaceState;
  readonly frame: TerminalSurfaceFrame | null;
  readonly surface: CellSurface | undefined;
  readonly cursor: TerminalSurfaceFrame["cursor"];
  readonly scrollback: readonly string[];
  readonly viewport: TerminalSurfaceViewport;
  readonly selection: TerminalSurfaceSelection | null;
  readonly focused: boolean;
  readonly capturedPointerIds: readonly number[];
  readonly inputSupported: boolean;
  readonly resizeSupported: boolean;
  readonly nativeAdmission?: TerminalSurfaceNativeAdmission;
}

export interface TerminalSurfaceControllerOptions {
  readonly frame?: TerminalSurfaceFrame | null;
  /** An already-admitted canonical cell surface. */
  readonly surface?: CellSurface;
  /** Host-owned admission callback for the canonical child cell surface. */
  readonly nativeAdmission?: TerminalSurfaceNativeAdmission;
  readonly state?: TerminalSurfaceState;
  /** Alias for state. */
  readonly status?: TerminalSurfaceState;
  readonly scrollback?: readonly string[];
  readonly columns?: number;
  readonly rows?: number;
  readonly offsetColumn?: number;
  readonly offsetRow?: number;
  readonly selection?: TerminalSurfaceSelection | null;
  readonly focused?: boolean;
  readonly maxInputBytes?: number;
  /** Caller-owned child PTY/input boundary; this adapter never owns it. */
  readonly onInput?: (bytes: Uint8Array) => void;
  /** Caller-owned child PTY/model resize boundary. */
  readonly onResize?: (size: TerminalSurfaceSize) => void;
  /** Optional caller-owned copy boundary. */
  readonly onCopy?: (selection: TerminalSurfaceSelection | null) => string;
  /** Releases caller-owned child placement/process resources, retaining failures for retry. */
  readonly onCleanup?: () => void;
}

export interface TerminalSurfaceProps extends UICommonProps {
  readonly frame?: TerminalSurfaceFrame | null;
  /** Prefer a canonical CellSurface to keep frame data on the native path. */
  readonly surface?: CellSurface;
  readonly scrollback?: readonly string[];
  readonly controller?: TerminalSurfaceControllerLike;
  readonly state?: TerminalSurfaceState;
  /** Alias for state. */
  readonly status?: TerminalSurfaceState;
  readonly error?: string;
  readonly label?: string;
  readonly loadingLabel?: string;
  readonly exitedLabel?: string;
  readonly errorLabel?: string;
  readonly unsupportedLabel?: string;
  readonly closedLabel?: string;
  readonly disclosure?: string;
  readonly columns?: number | "auto";
  readonly rows?: number | "auto";
  readonly offsetColumn?: number;
  readonly offsetRow?: number;
  readonly selection?: TerminalSurfaceSelection | SelectionController | null;
  readonly focused?: boolean;
  readonly profile?: UnicodeProfileId;
  /** Host-owned native cell admission; omitted values render the surface fallback. */
  readonly nativeAdmission?: CustomSurfaceMountOptions["nativeAdmission"];
  /** Keep this adapter cell-rendered even when a richer host path exists. */
  readonly forceCell?: boolean;
  readonly focusCommandId?: string;
  readonly copyCommandId?: string;
  readonly captureCommandId?: string;
  readonly scrollCommandId?: string;
}

/** Structural controller seam keeps the view independent of process ownership. */
export interface TerminalSurfaceControllerLike {
  readonly snapshot: TerminalSurfaceSnapshot;
  readonly unmount?: () => TerminalSurfaceSnapshot;
}
