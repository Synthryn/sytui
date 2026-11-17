import { createElement, useSyncExternalStore } from "react";
import { Button, componentThemeCss, run, useRenderContext } from "sytui";

const INITIAL_VIEWPORT = Object.freeze({ columns: 80, rows: 24 });
const OBSERVED_CONPTY_BUILD = readConptyBuild();
// A card is 34 columns by 7 rows; below 40 columns it fills the width, so the button stays reachable.
const CARD_CLASS =
  "flex flex-col w-[272px] h-[56px] p-1 bg-muted text-foreground";
const NARROW_CARD_CLASS = "flex flex-col w-full bg-muted text-foreground";

/**
 * A deliberately small application used only by the external PTY harness.
 * Every state transition goes through the public store and facade contracts.
 */
function createSmokeStore() {
  let state = Object.freeze({
    keyboard: "waiting",
    activation: "waiting",
    resize: "waiting",
    viewport: INITIAL_VIEWPORT,
  });
  let disposed = false;
  const listeners = new Set();

  const update = (next) => {
    if (disposed) return;
    state = Object.freeze(next);
    for (const listener of listeners) listener();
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
    recordActivation: (route) =>
      update({ ...state, activation: route, viewport: state.viewport }),
    recordKeyboard: (key) =>
      update({ ...state, keyboard: key, viewport: state.viewport }),
    recordResize: (columns, rows) => {
      const viewport = Object.freeze({ columns, rows });
      update({ ...state, resize: `${columns}x${rows}`, viewport });
    },
  };
}

function SmokeView({ store }) {
  const state = useSyncExternalStore(
    store.subscribe,
    store.getSnapshot,
    store.getSnapshot,
  );
  const { viewport } = useRenderContext();
  return createElement(
    "view",
    { className: "flex flex-col w-full h-full p-1" },
    createElement(
      "view",
      { className: viewport.columns < 40 ? NARROW_CARD_CLASS : CARD_CLASS },
      createElement("text", { className: "text-primary" }, "sytui pty smoke"),
      createElement("text", null, `keyboard ${state.keyboard}`),
      createElement("text", null, `input ${state.activation}`),
      createElement("text", null, `resize ${state.resize}`),
      createElement(
        "text",
        { className: "text-muted-foreground" },
        `viewport ${viewport.columns}x${viewport.rows}`,
      ),
      createElement(
        Button,
        {
          onPress: (event) =>
            store.recordActivation(
              event.pointerType === "keyboard"
                ? "keyboard"
                : event.pointerType === "mouse"
                  ? "pointer"
                  : "programmatic",
            ),
        },
        createElement(
          "text",
          { className: "text-primary" },
          "[ enter / click ]",
        ),
      ),
    ),
  );
}

async function runSmokeApp(mode = readExitMode()) {
  const store = createSmokeStore();
  let handle;
  const keepAlive =
    mode === "job-control" ? setInterval(() => undefined, 1_000) : undefined;
  const jobControlHooks = {
    on: (signal, listener) => process.on(signal, listener),
    removeListener: (signal, listener) =>
      process.removeListener(signal, listener),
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
        noColor:
          typeof process.env.NO_COLOR === "string" &&
          process.env.NO_COLOR.length > 0,
        ...(OBSERVED_CONPTY_BUILD === undefined
          ? {}
          : { conptyBuild: OBSERVED_CONPTY_BUILD }),
      },
      onRead: (receipt) => {
        for (const candidate of receipt.events) {
          if (candidate.type === "resize")
            store.recordResize(candidate.columns, candidate.rows);
        }
        if (
          receipt.events.some(
            (candidate) =>
              candidate.type === "key" &&
              candidate.key.toLowerCase() === "enter",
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
              jobControlStop: () => undefined,
              jobControlSource: jobControlHooks,
            },
          }
        : {}),
      ...(mode === "eof" ? { rawMode: false } : {}),
    },
  };
  handle = run(createElement(SmokeView, { store }), appOptions);
  try {
    const receipt = await handle.waitUntilExit();
    const expectedOutcome = mode === "eof" ? "eof" : "closed";
    if (receipt.outcome !== expectedOutcome) {
      throw new Error(
        `PTY smoke expected ${expectedOutcome}, ended with ${receipt.outcome}`,
      );
    }
    handle.exit();
    handle.exit();
  } finally {
    store.dispose();
    clearInterval(keepAlive);
  }
}

function isQuitEvent(event) {
  return event.type === "text"
    ? event.text === "q"
    : event.type === "key" && event.key === "q";
}

function readExitMode() {
  const argument = process.argv[2];
  if (argument === "--ctrl-c") return "ctrl-c";
  if (argument === "--eof") return "eof";
  if (argument === "--probe") return "probe";
  if (argument === "--split") return "split";
  if (argument === "--suspend") return "suspend";
  if (argument === "--job-control") return "job-control";
  return "q";
}

function isProbeReply(event) {
  return (
    event.type === "reply" && event.kind === "osc" && event.command === "1"
  );
}

function isSplitKey(event) {
  return event.type === "key" && event.key === "ArrowUp";
}

function isSuspendKey(event) {
  return (
    event.type === "key" &&
    event.key === "z" &&
    event.modifiers.includes("ctrl")
  );
}

function readConptyBuild() {
  if (process.platform !== "win32") return undefined;
  const value = process.env.SYTUI_TEST_CONPTY_BUILD;
  if (value === undefined)
    throw new Error("SYTUI_TEST_CONPTY_BUILD is required on Windows");
  const match = /^(\d+)\.(\d+)\.(\d+)$/u.exec(value);
  if (match === null) throw new Error("SYTUI_TEST_CONPTY_BUILD is malformed");
  const major = Number(match[1]);
  const minor = Number(match[2]);
  const build = Number(match[3]);
  if (
    ![major, minor, build].every(
      (part) => Number.isSafeInteger(part) && part <= 65_535,
    )
  ) {
    throw new Error("SYTUI_TEST_CONPTY_BUILD is malformed");
  }
  if (!(
    major > 10 ||
    (major === 10 && (minor > 0 || (minor === 0 && build >= 17_763)))
  )) {
    throw new Error("SYTUI_TEST_CONPTY_BUILD is unsupported");
  }
  return Object.freeze({ major, minor, build });
}

await runSmokeApp();
