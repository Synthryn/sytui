export * from "@sytui/ui";
export {
  TERMINAL_SURFACE_DISCLOSURE,
  TERMINAL_SURFACE_PROTOCOL,
  MAX_TERMINAL_SURFACE_COLUMNS,
  MAX_TERMINAL_SURFACE_ROWS,
  MAX_TERMINAL_SURFACE_SCROLLBACK_ROWS,
  MAX_TERMINAL_SURFACE_LINE_LENGTH,
  MAX_TERMINAL_SURFACE_INPUT_BYTES,
  MAX_TERMINAL_SURFACE_POINTER_CAPTURES,
} from "./components/terminal-surface/terminal-surface-types.ts";
export type {
  TerminalSurfaceControllerOptions,
  TerminalSurfaceControllerLike,
  TerminalSurfaceFrame,
  TerminalSurfacePoint,
  TerminalSurfaceSelection,
  TerminalSurfaceSize,
  TerminalSurfaceSnapshot,
  TerminalSurfaceState,
  TerminalSurfaceViewport,
} from "./components/terminal-surface/terminal-surface-types.ts";
export { TerminalSurfaceController } from "./components/terminal-surface/terminal-surface-controller.ts";
