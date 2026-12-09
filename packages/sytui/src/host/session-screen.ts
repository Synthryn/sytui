import type { InputEvent } from "./input-types.ts";
import type { TerminalMode } from "./mode-lease.ts";
import type { TerminalDimensions } from "./platform-adapter.ts";
import {
  normalizeFooterHeight,
  resolveScreenOptions,
  screenGeometry,
  type ExternalOutputMode,
  type ScreenMode,
  type TerminalScreenGeometry,
  type TerminalScreenOptions,
} from "./screen.ts";

export interface SessionScreenState {
  options: TerminalScreenOptions;
  geometry: TerminalScreenGeometry;
}

export interface SessionScreenOptionsInput {
  readonly screenMode?: ScreenMode;
  readonly footerHeight?: number;
  readonly externalOutputMode?: ExternalOutputMode;
  readonly terminalDimensions?: TerminalDimensions;
}

export interface SessionScreenSnapshot {
  readonly screenMode: ScreenMode;
  readonly footerHeight: number;
  readonly requestedFooterHeight: number;
  readonly externalOutputMode: ExternalOutputMode;
  readonly geometry: TerminalScreenGeometry;
}

function createSessionScreen(
  screenMode: unknown,
  footerHeight: unknown,
  externalOutputMode: unknown,
  dimensions: TerminalDimensions | undefined,
): SessionScreenState {
  const options = resolveScreenOptions(screenMode, footerHeight, externalOutputMode);
  const terminal = dimensions ?? { columns: 80, rows: 24 };
  if (!positiveDimensions(terminal)) {
    throw new TypeError("terminal dimensions must be positive integers");
  }
  return { options, geometry: screenGeometry(options, terminal) };
}

export function createSessionScreenFromOptions(
  options: SessionScreenOptionsInput,
): SessionScreenState {
  return createSessionScreen(
    options.screenMode,
    options.footerHeight,
    options.externalOutputMode,
    options.terminalDimensions,
  );
}

export function sessionScreenSnapshot(
  screen: TerminalScreenOptions,
  geometry: TerminalScreenGeometry,
): SessionScreenSnapshot {
  return Object.freeze({
    screenMode: screen.screenMode,
    footerHeight: geometry.effectiveFooterHeight,
    requestedFooterHeight: screen.footerHeight,
    externalOutputMode: screen.externalOutputMode,
    geometry,
  });
}

export function assertInitialScreenMode(
  screen: TerminalScreenOptions,
  initialModes: readonly TerminalMode[],
): void {
  if (screen.screenMode !== "alternate-screen" && initialModes.includes("alternate-screen")) {
    throw new TypeError("alternate-screen is incompatible with the selected screen mode");
  }
}

function mapScreenResizeEvents(
  events: readonly InputEvent[],
  screen: ScreenMode,
  geometry: TerminalScreenGeometry,
): readonly InputEvent[] {
  if (screen !== "split-footer" || !events.some((event) => event.type === "resize")) return events;
  return events.map((event) =>
    event.type === "resize"
      ? Object.freeze({ ...event, columns: geometry.renderWidth, rows: geometry.renderHeight })
      : event,
  );
}

export function resizeSessionScreen(
  screen: SessionScreenState,
  events: readonly InputEvent[],
  dimensions: TerminalDimensions,
): readonly InputEvent[] {
  if (!events.some((event) => event.type === "resize")) return events;
  screen.geometry = screenGeometry(screen.options, dimensions);
  return mapScreenResizeEvents(events, screen.options.screenMode, screen.geometry);
}

/** Change the split-footer height at runtime; the geometry re-clamps to the current terminal. */
export function setSessionFooterHeight(screen: SessionScreenState, rows: unknown): void {
  if (screen.options.screenMode !== "split-footer") {
    throw new TypeError("footer height can only change in split-footer screen mode");
  }
  screen.options = Object.freeze({ ...screen.options, footerHeight: normalizeFooterHeight(rows) });
  const { terminalWidth, terminalHeight } = screen.geometry;
  screen.geometry = screenGeometry(screen.options, {
    columns: terminalWidth,
    rows: terminalHeight,
  });
}

export type { TerminalScreenGeometry, TerminalScreenOptions };

function positiveDimensions(value: TerminalDimensions): boolean {
  return (
    Number.isSafeInteger(value.columns) &&
    value.columns > 0 &&
    Number.isSafeInteger(value.rows) &&
    value.rows > 0
  );
}
