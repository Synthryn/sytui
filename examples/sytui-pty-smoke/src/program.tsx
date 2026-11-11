import { useSyncExternalStore } from "react";
import { useRenderContext } from "@sytui/react";
import {
  Button,
  componentThemeCss,
  run,
  type SytuiInputEvent,
  type SytuiInputReadReceipt,
  type SytuiHandle,
  type RunOptions,
  type SytuiJobControlHooks,
} from "sytui";

const INITIAL_VIEWPORT = Object.freeze({ columns: 80, rows: 24 });
const OBSERVED_CONPTY_BUILD = readConptyBuild();
// A card is 34 columns by 7 rows; below 40 columns it fills the width, so the button stays reachable.
const CARD_CLASS = "flex flex-col w-[272px] h-[56px] p-1 bg-muted text-foreground";
const NARROW_CARD_CLASS = "flex flex-col w-full bg-muted text-foreground";

interface SmokeState {
  readonly keyboard: string;
  readonly activation: string;
  readonly resize: string;
  readonly viewport: Readonly<{ readonly columns: number; readonly rows: number }>;
}

interface SmokeStore {
  getSnapshot: () => SmokeState;
  subscribe: (listener: () => void) => () => void;
  dispose: () => void;
  recordActivation: (route: "keyboard" | "pointer" | "programmatic") => void;
  recordKeyboard: (key: string) => void;
  recordResize: (columns: number, rows: number) => void;
}

type SmokeExitMode = "q" | "ctrl-c" | "eof" | "probe" | "split" | "suspend" | "job-control";

/**
 * A deliberately small application used only by the external PTY harness.
 * Every state transition goes through the public store and facade contracts.
 */
export function createSmokeStore(): SmokeStore {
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

function SmokeView({ store }: { readonly store: SmokeStore }) {
  const state = useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot);
  const { viewport } = useRenderContext();
  return (
    <view className="flex flex-col w-full h-full p-1">
      <view className={viewport.columns < 40 ? NARROW_CARD_CLASS : CARD_CLASS}>
        <text className="text-primary">sytui pty smoke</text>
        <text>{`keyboard ${state.keyboard}`}</text>
        <text>{`input ${state.activation}`}</text>
        <text>{`resize ${state.resize}`}</text>
        <text className="text-muted-foreground">{`viewport ${viewport.columns}x${viewport.rows}`}</text>
        <Button
          onPress={(event) =>
            store.recordActivation(
              event.pointerType === "keyboard"
                ? "keyboard"
                : event.pointerType === "mouse"
                  ? "pointer"
                  : "programmatic",
            )
          }
        >
          <text className="text-primary">[ enter / click ]</text>
        </Button>
      </view>
    </view>
  );
}

export async function runSmokeApp(mode: SmokeExitMode = readExitMode()): Promise<void> {
  const store = createSmokeStore();
  let handle: SytuiHandle | undefined;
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
  const jobControlHooks: SytuiJobControlHooks = {
    on: (signal, listener): unknown => processBoundary.on(signal, listener),
    removeListener: (signal, listener): unknown => processBoundary.removeListener(signal, listener),
  };

  const appOptions = {
    tailwind: { theme: componentThemeCss() },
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
        for (const candidate of receipt.events) {
          if (candidate.type === "resize") store.recordResize(candidate.columns, candidate.rows);
        }
        if (
          receipt.events.some(
            (candidate) => candidate.type === "key" && candidate.key.toLowerCase() === "enter",
          )
        ) {
          store.recordKeyboard("enter");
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
          handle?.exit();
        }, 0);
      },
      ...(mode === "job-control"
        ? {
            interrupts: {
              jobControl: true,
              jobControlStop: (): void => undefined,
              jobControlSource: jobControlHooks,
            },
          }
        : {}),
      ...(mode === "eof" ? { rawMode: false } : {}),
    },
  } satisfies RunOptions;
  handle = run(<SmokeView store={store} />, appOptions);
  try {
    const receipt = await handle.waitUntilExit();
    const expectedOutcome = mode === "eof" ? "eof" : "closed";
    if (receipt.outcome !== expectedOutcome) {
      throw new Error(`PTY smoke expected ${expectedOutcome}, ended with ${receipt.outcome}`);
    }
    handle.exit();
    handle.exit();
  } finally {
    store.dispose();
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
