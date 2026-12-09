import type { TerminalDimensions } from "./platform-adapter.ts";

/** The terminal region owned by an application session. */
export type ScreenMode = "alternate-screen" | "main-screen" | "split-footer";

/** Routing for writes made through the configured output stream. */
export type ExternalOutputMode = "capture-stdout" | "passthrough";

/** Default footer size used by split-footer sessions. */
export const DEFAULT_FOOTER_HEIGHT = 12;

/** Resolved, validated screen ownership options. */
export interface TerminalScreenOptions {
  readonly screenMode: ScreenMode;
  readonly footerHeight: number;
  readonly externalOutputMode: ExternalOutputMode;
}

/** Render and terminal dimensions for one screen ownership policy. */
export interface TerminalScreenGeometry extends TerminalDimensions {
  /** Full terminal width. */
  readonly terminalWidth: number;
  /** Full terminal height. */
  readonly terminalHeight: number;
  /** Width exposed to the renderer. */
  readonly renderWidth: number;
  /** Height exposed to the renderer. */
  readonly renderHeight: number;
  /** Zero-based row offset of the renderer region. */
  readonly renderOffset: number;
  /** Requested footer height after integer normalization. */
  readonly footerHeight: number;
  /** Footer height capped to the current terminal. */
  readonly effectiveFooterHeight: number;
  readonly screenMode: ScreenMode;
}

/** Resolve screen defaults and reject combinations that cannot be safe. */
export function resolveScreenOptions(
  screenMode: unknown = "alternate-screen",
  footerHeight: unknown,
  externalOutputMode: unknown,
): TerminalScreenOptions {
  if (
    screenMode !== "alternate-screen" &&
    screenMode !== "main-screen" &&
    screenMode !== "split-footer"
  ) {
    throw new TypeError("screenMode must be alternate-screen, main-screen, or split-footer");
  }

  const normalizedFooterHeight =
    screenMode === "split-footer" ? normalizeFooterHeight(footerHeight) : DEFAULT_FOOTER_HEIGHT;
  const resolvedExternalOutputMode =
    externalOutputMode === undefined
      ? screenMode === "split-footer"
        ? "capture-stdout"
        : "passthrough"
      : externalOutputMode;
  if (
    resolvedExternalOutputMode !== "capture-stdout" &&
    resolvedExternalOutputMode !== "passthrough"
  ) {
    throw new TypeError("externalOutputMode must be capture-stdout or passthrough");
  }
  if (resolvedExternalOutputMode === "capture-stdout" && screenMode !== "split-footer") {
    throw new TypeError('externalOutputMode "capture-stdout" requires screenMode "split-footer"');
  }
  return Object.freeze({
    screenMode,
    footerHeight: normalizedFooterHeight,
    externalOutputMode: resolvedExternalOutputMode,
  });
}

/** Calculate the legal render region for a terminal size. */
export function screenGeometry(
  options: TerminalScreenOptions,
  dimensions: TerminalDimensions,
): TerminalScreenGeometry {
  const terminalWidth = Math.max(0, dimensions.columns);
  const terminalHeight = Math.max(0, dimensions.rows);
  const split = options.screenMode === "split-footer";
  const effectiveFooterHeight = split ? Math.min(options.footerHeight, terminalHeight) : 0;
  const renderHeight = split ? effectiveFooterHeight : terminalHeight;
  const renderOffset = split ? terminalHeight - effectiveFooterHeight : 0;
  return Object.freeze({
    columns: terminalWidth,
    rows: renderHeight,
    terminalWidth,
    terminalHeight,
    renderWidth: terminalWidth,
    renderHeight,
    renderOffset,
    footerHeight: options.footerHeight,
    effectiveFooterHeight,
    screenMode: options.screenMode,
  });
}

/** A footer height option as rows: an auto footer starts at one row and grows with its content. */
export function footerHeightRows(value: number | "auto" | undefined): number {
  return value === "auto" ? 1 : normalizeFooterHeight(value);
}

/** Validate a footer height request: a finite number above zero, truncated to whole rows. */
export function normalizeFooterHeight(value: unknown): number {
  if (value === undefined) return DEFAULT_FOOTER_HEIGHT;
  if (typeof value !== "number" || !Number.isFinite(value)) {
    throw new TypeError("footerHeight must be a finite number");
  }
  const normalized = Math.trunc(value);
  if (normalized <= 0) throw new TypeError("footerHeight must be greater than 0");
  return normalized;
}
