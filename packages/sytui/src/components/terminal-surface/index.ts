export {
  TerminalSurface,
  MAX_TERMINAL_SURFACE_COLUMNS,
  MAX_TERMINAL_SURFACE_ROWS,
  type CellSurface,
  type CellSurfaceFrame,
  type TerminalSurfaceProps,
  type TerminalSurfaceRenderProps,
  type TerminalSurfaceState,
} from "./terminal-surface.ts";
export type { TerminalSurfaceProcessProps } from "./terminal-surface-hosted.ts";
export {
  TERMINAL_SURFACE_DISCLOSURE,
  TERMINAL_SURFACE_PROTOCOL,
  MAX_TERMINAL_SURFACE_SCROLLBACK_ROWS,
  MAX_TERMINAL_SURFACE_LINE_LENGTH,
  MAX_TERMINAL_SURFACE_INPUT_BYTES,
  MAX_TERMINAL_SURFACE_POINTER_CAPTURES,
  type TerminalSurfaceControllerOptions,
  type TerminalSurfaceControllerLike,
  type TerminalSurfaceFrame,
  type TerminalSurfacePoint,
  type TerminalSurfaceSelection,
  type TerminalSurfaceSize,
  type TerminalSurfaceSnapshot,
  type TerminalSurfaceViewport,
} from "./terminal-surface-types.ts";
export { TerminalSurfaceController } from "./terminal-surface-controller.ts";
