import type { CellSurface, CellSurfaceFrame } from "../../core/cell-surface.ts";

export const TERMINAL_SURFACE_DISCLOSURE =
  "embedded child terminal; rendering remains child-owned and is not migrated or restyled";

export const TERMINAL_SURFACE_PROTOCOL = "sytui.child-vt/0.1";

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

export interface TerminalSurfaceSnapshot {
  readonly state: TerminalSurfaceState;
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
}

export interface TerminalSurfaceControllerOptions {
  readonly frame?: TerminalSurfaceFrame | null;
  readonly surface?: CellSurface;
  readonly state?: TerminalSurfaceState;
  readonly status?: TerminalSurfaceState;
  readonly scrollback?: readonly string[];
  readonly columns?: number;
  readonly rows?: number;
  readonly offsetColumn?: number;
  readonly offsetRow?: number;
  readonly selection?: TerminalSurfaceSelection | null;
  readonly focused?: boolean;
  readonly maxInputBytes?: number;
  readonly onInput?: (bytes: Uint8Array) => void;
  readonly onResize?: (size: TerminalSurfaceSize) => void;
  readonly onCopy?: (selection: TerminalSurfaceSelection | null) => string;
  readonly onCleanup?: () => void;
}

export interface TerminalSurfaceControllerLike {
  readonly snapshot: TerminalSurfaceSnapshot;
  readonly unmount?: () => TerminalSurfaceSnapshot;
}
