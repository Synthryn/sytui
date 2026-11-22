import * as React from "react";
import { createElement, useEffect, useMemo, type CSSProperties, type ReactElement } from "react";
import type { ChildScreen, ChildScreenStyle } from "../../jsx/index.ts";
import type { DirectKeyEvent, DirectPasteEvent, DirectPointerEvent } from "../../direct-events.ts";
import { useRenderContext, type DirectWheelEvent } from "../../react/index.ts";
import { cells } from "../shared/cell-fallback.ts";
import { useContentStable, useEvent } from "../shared/utils.ts";
import {
  encodeChildKey,
  encodeChildPaste,
  encodeChildPointer,
  matchesChord,
  parseChord,
  type ChildPointer,
  type ChildPointerPhase,
} from "./terminal-surface-keys.ts";
import { ChildSession } from "./terminal-surface-session.ts";
import type { TerminalSurfaceState } from "./terminal-surface-types.ts";

/** The chord that hands focus back to the app. */
const DEFAULT_ESCAPE_CHORD = "ctrl+\\";

/** The props of `TerminalSurface` that run a child process in the surface. */
export interface TerminalSurfaceProcessProps {
  /** Executable to run on its own PTY, for example `lazygit` or `nvim`; never passed through a shell. */
  command?: string;
  args?: readonly string[];
  /** Working directory of the child. Default: the app's. */
  cwd?: string;
  /**
   * While the surface has focus every key, pointer report and paste goes to the child except this
   * chord, which returns focus to the app and calls `onEscape`. Default `"ctrl+\"`; a terminal
   * without the Kitty keyboard protocol delivers it as the legacy control byte 0x1c.
   */
  escapeChord?: string;
  /** Called after the escape chord moved focus out of the surface. */
  onEscape?: () => void;
  /** Called once when the child ends by itself, with its exit code or the signal that ended it. */
  onExit?: (exit: { readonly code: number | null; readonly signal: number | null }) => void;
}

export interface HostedChild {
  readonly state: TerminalSurfaceState;
  readonly screen: ChildScreen | undefined;
  readonly error: string | undefined;
  /** Focus, keyboard and pointer handlers for the surface element. */
  readonly handlers: Readonly<Record<string, unknown>>;
}

const NO_ARGS: readonly string[] = [];
const IDLE = { state: "loading", screen: undefined, error: undefined } as const;
const subscribeNothing = (): (() => void) => () => undefined;
const idleSnapshot = (): typeof IDLE => IDLE;

/**
 * Runs the child process of `props.command` for as long as the surface is mounted and reads its
 * screen. Returns null without a command; hooks run in every case so a surface keeps one hook order.
 */
export function useHostedChild(
  props: TerminalSurfaceProcessProps,
  columns: number,
  rows: number,
): HostedChild | null {
  const provider = useRenderContext().childProcess;
  const args = useContentStable(props.args ?? NO_ARGS);
  const onExit = useEvent(props.onExit);
  const size = useEvent(() => ({ columns, rows }));
  const { command, cwd } = props;
  const session = useMemo(
    () =>
      command === undefined
        ? undefined
        : new ChildSession({
            provider,
            executable: command,
            args,
            cwd,
            onExit: (exit) => onExit?.(exit),
          }),
    [provider, command, args, cwd, onExit],
  );
  // A namespace read: React 17 lacks the hook, and a named import would fail before the version guard.
  const snapshot = React.useSyncExternalStore(
    session?.subscribe ?? subscribeNothing,
    session?.getSnapshot ?? idleSnapshot,
  );
  useEffect(() => {
    if (session === undefined) return undefined;
    const initial = size();
    session.start(initial.columns, initial.rows);
    return () => {
      session.dispose();
    };
  }, [session, size]);
  useEffect(() => {
    session?.resize(columns, rows);
  }, [session, columns, rows]);
  const handlers = useChildHandlers(props, session, snapshot.screen);
  if (session === undefined) return null;
  return { state: snapshot.state, screen: snapshot.screen, error: snapshot.error, handlers };
}

function useChildHandlers(
  props: TerminalSurfaceProcessProps,
  session: ChildSession | undefined,
  screen: ChildScreen | undefined,
): Record<string, unknown> {
  const chord = useMemo(
    () => parseChord(props.escapeChord ?? DEFAULT_ESCAPE_CHORD),
    [props.escapeChord],
  );
  const onEscape = useEvent(props.onEscape);
  const onKeyDown = useEvent((event: DirectKeyEvent): void => {
    if (session === undefined || screen === undefined) return;
    event.preventDefault();
    if (matchesChord(event, chord)) {
      event.currentTarget.blur();
      onEscape?.();
      return;
    }
    const bytes = encodeChildKey(event, screen);
    if (bytes !== null) session.write(bytes);
  });
  const pointer = useEvent((phase: ChildPointerPhase, event: DirectPointerEvent): void => {
    if (session === undefined || screen === undefined) return;
    send(session, screen, {
      phase,
      column: event.localColumn,
      row: event.localRow,
      button: event.button,
      pressed: phase !== "move",
      modifiers: [],
    });
  });
  const onWheel = useEvent((event: DirectWheelEvent): void => {
    if (session === undefined || screen === undefined || event.deltaRow === 0) return;
    send(session, screen, {
      phase: "wheel",
      column: 0,
      row: 0,
      button: "primary",
      wheelRows: event.deltaRow,
      pressed: false,
      modifiers: [],
    });
  });
  const onPaste = useEvent((event: DirectPasteEvent): void => {
    if (session === undefined || screen === undefined) return;
    session.write(encodeChildPaste(event.text, screen));
  });
  return {
    focusable: session !== undefined && screen !== undefined,
    onKeyDown,
    onPaste,
    onPointerDown: (event: DirectPointerEvent) => {
      pointer("down", event);
    },
    onPointerUp: (event: DirectPointerEvent) => {
      pointer("up", event);
    },
    onPointerMove: (event: DirectPointerEvent) => {
      pointer("move", event);
    },
    onWheel,
  };
}

function send(session: ChildSession, screen: ChildScreen, pointer: ChildPointer): void {
  const bytes = encodeChildPointer(pointer, screen);
  if (bytes !== null) session.write(bytes);
}

function styleOf(style: ChildScreenStyle | undefined): CSSProperties | undefined {
  if (style === undefined) return undefined;
  const foreground = style.foreground === "default" ? undefined : style.foreground;
  const background = style.background === "default" ? undefined : style.background;
  const out: CSSProperties = {
    color: style.inverse ? (background ?? "black") : foreground,
    backgroundColor: style.inverse ? (foreground ?? "white") : background,
  };
  if (style.bold) out.fontWeight = "bold";
  if (style.italic) out.fontStyle = "italic";
  if (style.underline) out.textDecoration = "underline";
  if (style.dim) out.opacity = 0.6;
  return out;
}

/** The child's screen as one row element per line, each run a styled span. */
export function screenRows(screen: ChildScreen): ReactElement[] {
  return screen.lines.map((line, row) =>
    createElement(
      "div",
      {
        key: row,
        className: "flex flex-row",
        style: { height: cells(1), width: cells(screen.columns) },
      },
      line.map((run, index) =>
        createElement(
          "span",
          { key: index, className: "font-mono", style: styleOf(screen.styles[run.style]) },
          run.text,
        ),
      ),
    ),
  );
}
