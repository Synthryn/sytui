import { createElement } from "react";
import { NativeSource } from "@sytui/react";
import {
  createReactApp,
  defineTheme,
  type AppSource,
  type RenderContext,
  type SytuiInputEvent,
  type SytuiInputReadReceipt,
  type SytuiActionHandlers,
  type SytuiApp,
  type SytuiAppOptions,
  type SytuiJobControlHooks,
  type SytuiProcessSignal,
  type UIElement,
} from "sytui";
import { Button, createActionBinding, Stack, Text, withUIThemeGlyphs } from "sytui/ui";

const INITIAL_VIEWPORT = Object.freeze({ columns: 80, rows: 24 });
const OBSERVED_CONPTY_BUILD = readConptyBuild();
const SMOKE_THEME = withUIThemeGlyphs(
  defineTheme({
    id: "sytui-pty-smoke",
    mode: "dark",
    colorDepth: "ansi256",
    tokens: {
      canvas: "black",
      surface: "black",
      raised: "bright-black",
      card: "blue",
      text: "white",
      heading: "bright-white",
      accent: "cyan",
      muted: "bright-black",
      focus: "bright-cyan",
      selection: "blue",
      border: "bright-black",
      success: "green",
      warning: "yellow",
      danger: "red",
    },
    glyphs: {},
  }),
);
const ROOT_STYLE = Object.freeze({
  layout: Object.freeze({
    direction: "column" as const,
    width: Object.freeze({ kind: "fraction" as const, weight: 1 }),
    height: Object.freeze({ kind: "fraction" as const, weight: 1 }),
    padding: 1,
  }),
});
const CARD_STYLE = Object.freeze({
  layout: Object.freeze({
    direction: "column" as const,
    width: Object.freeze({ kind: "cells" as const, value: 34 }),
    height: Object.freeze({ kind: "cells" as const, value: 7 }),
    padding: 1,
  }),
  paint: Object.freeze({ background: "card", foreground: "text" }),
});
const NARROW_CARD_STYLE = Object.freeze({
  layout: Object.freeze({
    ...CARD_STYLE.layout,
    width: Object.freeze({ kind: "fraction" as const, weight: 1 }),
    padding: 0,
  }),
  paint: CARD_STYLE.paint,
});

interface SmokeState {
  readonly keyboard: string;
  readonly activation: string;
  readonly resize: string;
  readonly viewport: Readonly<{ readonly columns: number; readonly rows: number }>;
}

interface SmokeSource extends AppSource<SmokeState> {
  recordActivation(route: "keyboard" | "pointer" | "programmatic"): void;
  recordKeyboard(key: string): void;
  recordResize(columns: number, rows: number): void;
}

type SmokeExitMode = "q" | "ctrl-c" | "eof" | "probe" | "split" | "suspend" | "job-control";

/**
 * A deliberately small application used only by the external PTY harness.
 * Every state transition goes through the public source and facade contracts.
 */
export function createSmokeSource(): SmokeSource {
  let state: SmokeState = Object.freeze({
    keyboard: "waiting",
    activation: "waiting",
    resize: "waiting",
    viewport: INITIAL_VIEWPORT,
  });
  let disposed = false;
  const listeners = new Set<() => void>();

  const notify = (): void => {
    if (disposed) return;
    for (const listener of listeners) listener();
  };

  const update = (next: SmokeState): void => {
    if (disposed) return;
    state = Object.freeze(next);
    notify();
  };

  return {
    getSnapshot: () => state,
    subscribe(listener) {
      if (disposed) return () => undefined;
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    render(snapshot, context?: RenderContext): UIElement {
      const viewport = context?.viewport ?? snapshot.viewport;
      return renderSmokeView(snapshot, viewport);
    },
    dispose: () => {
      disposed = true;
      listeners.clear();
    },
    recordActivation: (route) => update({ ...state, activation: route, viewport: state.viewport }),
    recordKeyboard: (key) => update({ ...state, keyboard: key, viewport: state.viewport }),
    recordResize: (columns, rows) => {
      const viewport = Object.freeze({ columns, rows });
      update({ ...state, resize: `${columns}x${rows}`, viewport });
    },
  };
}

function renderSmokeView(
  state: SmokeState,
  viewport: Readonly<{ readonly columns: number; readonly rows: number }>,
): UIElement {
  return Stack({
    id: 1n,
    style: ROOT_STYLE,
    children: [
      Stack({
        id: "pty.card",
        style: viewport.columns < 40 ? NARROW_CARD_STYLE : CARD_STYLE,
        children: [
          Text({ text: "sytui pty smoke", tone: "accent" }),
          Text({
            text: state.keyboard === "enter" ? "keyboard enter" : `keyboard ${state.keyboard}`,
          }),
          Text({ text: `input ${state.activation}` }),
          Text({ text: `resize ${state.resize}` }),
          Text({ text: `viewport ${viewport.columns}x${viewport.rows}`, tone: "muted" }),
          Button({
            id: 2n,
            label: "acknowledge input",
            commandId: "pty.ack",
            bindings: [
              createActionBinding({
                commandId: "pty.ack",
                title: "acknowledge input",
                keyboardRoutes: [{ keys: ["Enter"] }],
                pointerRoutes: [{ gesture: "activate", button: "primary" }],
              }),
            ],
            children: Text({ text: "[ enter / click ]", tone: "success" }),
          }),
        ],
      }),
    ],
  });
}

export async function runSmokeApp(mode: SmokeExitMode = readExitMode()): Promise<void> {
  const source = createSmokeSource();
  let app: SytuiApp<null> | undefined;
  const keepAlive = mode === "job-control" ? setInterval(() => undefined, 1_000) : undefined;
  const processLike = globalThis as typeof globalThis & {
    readonly process?: Readonly<{
      readonly on?: (signal: string, listener: () => void) => unknown;
      readonly removeListener?: (signal: string, listener: () => void) => unknown;
    }>;
  };
  const processBoundary = processLike.process;
  if (processBoundary?.on === undefined || processBoundary.removeListener === undefined) {
    throw new Error("PTY smoke process signal boundary is unavailable");
  }
  const processHooks = {
    on: (signal: SytuiProcessSignal, listener: () => void): unknown =>
      processBoundary.on(signal, listener),
    removeListener: (signal: SytuiProcessSignal, listener: () => void): unknown =>
      processBoundary.removeListener(signal, listener),
  };
  const jobControlHooks: SytuiJobControlHooks = {
    on: (signal, listener): unknown => processBoundary.on(signal, listener),
    removeListener: (signal, listener): unknown => processBoundary.removeListener(signal, listener),
  };

  const actions: SytuiActionHandlers = Object.freeze({
    "pty.ack": (context) => source.recordActivation(context.inputRoute),
  });
  const appOptions = {
    source,
    actions,
    theme: SMOKE_THEME,
    advanced: {
      environment: {
        inputIsTTY: process.stdin.isTTY,
        outputIsTTY: process.stdout.isTTY,
        platform: process.platform,
        rawModeAvailable: typeof process.stdin.setRawMode === "function",
        term: process.env.TERM,
        capabilities: { route: "direct", synchronizedOutput: true },
        noColor: typeof process.env.NO_COLOR === "string" && process.env.NO_COLOR.length > 0,
        ...(OBSERVED_CONPTY_BUILD === undefined ? {} : { conptyBuild: OBSERVED_CONPTY_BUILD }),
      },
      onRead: (receipt: SytuiInputReadReceipt): void => {
        if (
          receipt.events.some(
            (candidate) => candidate.type === "key" && candidate.key.toLowerCase() === "enter",
          )
        ) {
          source.recordKeyboard("enter");
        }
        const event = receipt.events.find(
          (candidate) =>
            isQuitEvent(candidate) ||
            (mode === "probe" && isProbeReply(candidate)) ||
            (mode === "split" && isSplitKey(candidate)) ||
            (mode === "suspend" && isSuspendKey(candidate)),
        );
        if (event === undefined) return;
        setTimeout(() => {
          const closeOperation = app?.close();
          if (closeOperation !== undefined) void closeOperation.catch(() => undefined);
        }, 0);
      },
      ...(mode === "job-control"
        ? {
            interrupts: {
              jobControl: true,
              jobControlStop: (): void => undefined,
              jobControlSource: jobControlHooks,
              process: processHooks,
            },
          }
        : {}),
      ...(mode === "eof" ? { rawMode: false } : {}),
    },
    interactionOptions: {
      onKey: (event: { readonly key: string }): boolean => {
        if (event.key !== "q") source.recordKeyboard(event.key);
        return true;
      },
      onResize: (event: { readonly columns: number; readonly rows: number }): void => {
        source.recordResize(event.columns, event.rows);
      },
    },
  } satisfies SytuiAppOptions<SmokeState>;
  app = createReactApp({
    ...appOptions,
    element: createElement(NativeSource<SmokeState>, { source }),
  });
  try {
    const receipt = await app.run();
    const expectedOutcome = mode === "eof" ? "eof" : "closed";
    if (receipt.outcome !== expectedOutcome) {
      throw new Error(`PTY smoke expected ${expectedOutcome}, ended with ${receipt.outcome}`);
    }
    const runningApp = app;
    if (runningApp === undefined) throw new Error("PTY smoke app was not created");
    const [firstClose, secondClose] = await Promise.all([runningApp.close(), runningApp.close()]);
    if (firstClose.outcome !== "closed" || secondClose.outcome !== "closed") {
      throw new Error("PTY smoke close was not idempotent");
    }
  } finally {
    source.dispose?.();
    if (keepAlive !== undefined) clearInterval(keepAlive);
  }
}

function isQuitEvent(event: SytuiInputEvent): boolean {
  return event.type === "text" ? event.text === "q" : event.type === "key" && event.key === "q";
}

function readExitMode(): SmokeExitMode {
  const processLike = globalThis as typeof globalThis & {
    readonly process?: Readonly<{ readonly argv?: readonly unknown[] }>;
  };
  const argument = processLike.process?.argv?.[2];
  if (argument === "--ctrl-c") return "ctrl-c";
  if (argument === "--eof") return "eof";
  if (argument === "--probe") return "probe";
  if (argument === "--split") return "split";
  if (argument === "--suspend") return "suspend";
  if (argument === "--job-control") return "job-control";
  return "q";
}

function isProbeReply(event: SytuiInputEvent): boolean {
  return event.type === "reply" && event.kind === "osc" && event.command === "1";
}

function isSplitKey(event: SytuiInputEvent): boolean {
  return event.type === "key" && event.key === "ArrowUp";
}

function isSuspendKey(event: SytuiInputEvent): boolean {
  return event.type === "key" && event.key === "z" && event.modifiers.includes("ctrl");
}

function readConptyBuild():
  | Readonly<{ readonly major: number; readonly minor: number; readonly build: number }>
  | undefined {
  if (process.platform !== "win32") return undefined;
  const value = process.env.SYTUI_CONPTY_BUILD;
  if (value === undefined) throw new Error("SYTUI_CONPTY_BUILD is required on Windows");
  const match = /^(\d+)\.(\d+)\.(\d+)$/u.exec(value);
  if (match === null) throw new Error("SYTUI_CONPTY_BUILD is malformed");
  const major = Number(match[1]);
  const minor = Number(match[2]);
  const build = Number(match[3]);
  if (![major, minor, build].every((part) => Number.isSafeInteger(part) && part <= 65_535)) {
    throw new Error("SYTUI_CONPTY_BUILD is malformed");
  }
  if (!(major > 10 || (major === 10 && (minor > 0 || (minor === 0 && build >= 17_763))))) {
    throw new Error("SYTUI_CONPTY_BUILD is unsupported");
  }
  return Object.freeze({ major, minor, build });
}

await runSmokeApp();
