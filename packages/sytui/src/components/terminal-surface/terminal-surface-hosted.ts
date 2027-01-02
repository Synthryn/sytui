import * as React from "react";
import {
  createElement,
  useEffect,
  useMemo,
  useRef,
  type CSSProperties,
  type ReactElement,
} from "react";
import type { ChildScreen, ChildScreenStyle } from "../../jsx/index.ts";
import type {
  DirectKeyEvent,
  DirectPasteEvent,
  DirectPointerEvent,
} from "../../direct-event-types.ts";
import { useRenderContext, type DirectWheelEvent } from "../../react/index.ts";
import { useHandlerErrorReporter } from "../../react/root-context.ts";
import { containCallbacks } from "../../handler-errors.ts";
import type { HandlerErrorReporter } from "../../runtime/handler-error-reporter.ts";
import { columnsWide, IN_CELLS, rowsHigh } from "../shared/cell-fallback.ts";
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
import { ChildSession, type ChildSessionOptions } from "./terminal-surface-session.ts";
import type { TerminalSurfaceState } from "./terminal-surface-types.ts";

const DEFAULT_ESCAPE_CHORD = "ctrl+\\";

export interface TerminalSurfaceProcessProps {
  /** Executable to run on its own PTY, for example `lazygit` or `nvim`; never passed through a shell. */
  command?: string;
  args?: readonly string[];
  /** Working directory of the child. Default: the app's. */
  cwd?: string;
  /**
   * The one chord a focused surface does not send to the child: it leaves the surface. Ctrl+C goes
   * to the running child, so quitting the app from here is this chord, then Ctrl+C. Default `"ctrl+\"`, which a
   * terminal without the Kitty keyboard protocol delivers as the control byte 0x1c.
   */
  escapeChord?: string;
  onEscape?: () => void;
  /** Called once when the child ends by itself, with its exit code or the signal that ended it. */
  onExit?: (exit: { readonly code: number | null; readonly signal: number | null }) => void;
  /** Called with the reason when the command cannot start or its terminal fails. */
  onError?: (message: string) => void;
  /** The child set its window title. */
  onTitle?: (title: string) => void;
  /** The child rang the bell; rings that arrive together are one call. */
  onBell?: () => void;
  /** The child asked to put text on the clipboard. Nothing is copied unless this does it. */
  onClipboardWrite?: (text: string) => void;
  /** The child did not take `bytes` of typed or pasted input: too much is already waiting. */
  onInputRefused?: (bytes: number) => void;
}

export interface HostedChild {
  readonly state: TerminalSurfaceState;
  readonly screen: ChildScreen | undefined;
  readonly error: string | undefined;
  readonly handlers: Readonly<Record<string, unknown>>;
}

const NO_ARGS: readonly string[] = [];
const IDLE = { state: "loading", screen: undefined, error: undefined } as const;
const subscribeNothing = (): (() => void) => () => undefined;
const idleSnapshot = (): typeof IDLE => IDLE;

/** Null without a command; the hooks still run so a surface keeps one hook order. */
export function useHostedChild(
  props: TerminalSurfaceProcessProps,
  columns: number,
  rows: number,
): HostedChild | null {
  const provider = useRenderContext().childProcess;
  const args = useContentStable(props.args ?? NO_ARGS);
  const onExit = useEvent(props.onExit);
  const onError = useEvent(props.onError);
  const onTitle = useEvent(props.onTitle);
  const onBell = useEvent(props.onBell);
  const onClipboardWrite = useEvent(props.onClipboardWrite);
  const size = useEvent(() => ({ columns, rows }));
  // The child is read on a timer, where no event delivery guards what a handler throws.
  const report = useHandlerErrorReporter();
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
            ...guarded(report, {
              onExit: (exit) => onExit?.(exit),
              onError: (message) => onError?.(message),
              onTitle: (title) => onTitle?.(title),
              onBell: () => onBell?.(),
              onClipboardWrite: (text) => onClipboardWrite?.(text),
            }),
          }),
    [provider, command, args, cwd, onExit, onError, onTitle, onBell, onClipboardWrite, report],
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
  const handlers = useChildHandlers(props, session, snapshot.screen, snapshot.state === "running");
  if (session === undefined) return null;
  return { state: snapshot.state, screen: snapshot.screen, error: snapshot.error, handlers };
}

type ChildCallbacks = Pick<
  ChildSessionOptions,
  "onExit" | "onError" | "onTitle" | "onBell" | "onClipboardWrite"
>;

/** Under `strictHandlers` there is no reporter, and a throw stays a throw. */
function guarded(report: HandlerErrorReporter | null, callbacks: ChildCallbacks): ChildCallbacks {
  return report === null ? callbacks : containCallbacks(callbacks, report);
}

function useChildHandlers(
  props: TerminalSurfaceProcessProps,
  session: ChildSession | undefined,
  screen: ChildScreen | undefined,
  running: boolean,
): Record<string, unknown> {
  const chord = useMemo(
    () => parseChord(props.escapeChord ?? DEFAULT_ESCAPE_CHORD),
    [props.escapeChord],
  );
  const onEscape = useEvent(props.onEscape);
  const onInputRefused = useEvent(props.onInputRefused);
  const type = (child: ChildSession, bytes: Uint8Array): void => {
    // Typing returns a scrolled-back view to the prompt it types at.
    child.scrollBy(Number.MAX_SAFE_INTEGER);
    if (!child.write(bytes) && child.getSnapshot().state === "running") {
      onInputRefused?.(bytes.length);
    }
  };
  const onKeyDown = useEvent((event: DirectKeyEvent): void => {
    if (session === undefined || screen === undefined) return;
    event.preventDefault();
    if (matchesChord(event, chord)) {
      event.currentTarget.blur();
      onEscape?.();
      return;
    }
    const bytes = encodeChildKey(event, screen);
    if (bytes !== null) type(session, bytes);
  });
  // Moves name no button and wheel events carry no cell, so the last press and cell are kept here.
  const held = useRef<string | undefined>(undefined);
  const cell = useRef({ column: 0, row: 0 });
  const pointer = useEvent((phase: ChildPointerPhase, event: DirectPointerEvent): void => {
    if (session === undefined || screen === undefined) return;
    if (phase === "down") held.current = event.button;
    cell.current = {
      column: Math.min(Math.max(event.localColumn, 0), screen.columns - 1),
      row: Math.min(Math.max(event.localRow, 0), screen.rows - 1),
    };
    send(session, screen, {
      phase,
      ...cell.current,
      button: phase === "move" ? (held.current ?? "primary") : event.button,
      pressed: held.current !== undefined,
      modifiers: event.modifiers,
    });
    if (phase === "up") held.current = undefined;
  });
  const onWheel = useEvent((event: DirectWheelEvent): void => {
    // Shift turns the report sideways; the child and the history read it as rows.
    const rows = event.deltaRow || (event.modifiers.includes("shift") ? event.deltaColumn : 0);
    if (session === undefined || screen === undefined || rows === 0) return;
    if (screen.mouse === 0) {
      // The alternate screen has no history: a pager or an editor gets arrow keys instead.
      if (screen.alternate) arrows(session, screen, rows);
      else session.scrollBy(rows);
      return;
    }
    send(session, screen, {
      phase: "wheel",
      ...cell.current,
      button: "primary",
      wheelRows: rows,
      pressed: false,
      modifiers: event.modifiers,
    });
  });
  const onPaste = useEvent((event: DirectPasteEvent): void => {
    if (session === undefined || screen === undefined) return;
    type(session, encodeChildPaste(event.text, screen));
  });
  return {
    focusable: session !== undefined && screen !== undefined,
    rawInterrupt: running,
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

/** Cursor keys a wheel step stands for, as Kitty and VTE send them. */
const WHEEL_ARROWS = 3;

function arrows(session: ChildSession, screen: ChildScreen, rows: number): void {
  const key = encodeChildKey(
    { key: rows < 0 ? "ArrowUp" : "ArrowDown", text: null, modifiers: [] },
    screen,
  );
  if (key === null) return;
  const bytes = new Uint8Array(key.length * WHEEL_ARROWS * Math.abs(rows));
  for (let at = 0; at < bytes.length; at += key.length) bytes.set(key, at);
  session.write(bytes);
}

function send(session: ChildSession, screen: ChildScreen, pointer: ChildPointer): void {
  const bytes = encodeChildPointer(pointer, screen);
  if (bytes !== null) session.write(bytes);
}

/**
 * The 16 ANSI colours, which the native screen names: CSS does not know the bright ones, and its own
 * `blue` or `yellow` is hardly readable as text. The hues read at 3:1 or better on black and white.
 */
const ANSI_COLORS: Readonly<Record<string, string>> = {
  black: "#000000",
  red: "#d0393e",
  green: "#1d8a3a",
  yellow: "#996f00",
  blue: "#2f74dd",
  magenta: "#b04ac0",
  cyan: "#0e8592",
  white: "#d0d0d0",
  "bright-black": "#767676",
  "bright-red": "#ee4c50",
  "bright-green": "#27a346",
  "bright-yellow": "#b58900",
  "bright-blue": "#4a8ef0",
  "bright-magenta": "#d060dd",
  "bright-cyan": "#1a9cab",
  "bright-white": "#ffffff",
};

/** `color` as CSS; undefined for the terminal's default. */
function paneColor(color: string): string | undefined {
  return color === "default" ? undefined : (ANSI_COLORS[color] ?? color);
}

function styleOf(style: ChildScreenStyle | undefined): CSSProperties | undefined {
  if (style === undefined) return undefined;
  const foreground = paneColor(style.foreground);
  const background = paneColor(style.background);
  const out: CSSProperties = {
    color: style.inverse ? (background ?? "black") : foreground,
    backgroundColor: style.inverse ? (foreground ?? "white") : background,
  };
  if (style.bold) out.fontWeight = "bold";
  if (style.italic) out.fontStyle = "italic";
  if (style.strikethrough === true) {
    out.textDecoration = style.underline ? "underline line-through" : "line-through";
  } else if (style.underline) out.textDecoration = "underline";
  if (style.dim) out.opacity = 0.6;
  return out;
}

export function screenRows(screen: ChildScreen): ReactElement[] {
  return screen.lines.map((line, row) =>
    createElement(
      "div",
      {
        key: row,
        className: "flex flex-row",
        style: { height: rowsHigh(1), width: columnsWide(screen.columns) },
      },
      line.map((run, index) =>
        createElement(
          "span",
          {
            key: index,
            className: "font-mono",
            ...IN_CELLS,
            style: styleOf(screen.styles[run.style]),
          },
          run.text,
        ),
      ),
    ),
  );
}
