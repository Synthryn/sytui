import process from "node:process";

/**
 * What the native session does without putting work into its queue, or may always put there. Every
 * other method is refused at random as a full queue refuses it, new ones included.
 */
const NEVER_REFUSED = new Set([
  "constructor",
  // A full queue takes these two all the same.
  "resumeTerminal",
  "suspendTerminal",
  "cancelMotion",
  "commitMotionFrame",
  "completionReceipt",
  "deferPresentation",
  "dispose",
  "drainEvents",
  "drainInputEvents",
  "drainInputEventsWithProvenance",
  "drainOutput",
  "drainOutputWithProvenance",
  "enableCompletionReceipts",
  "enableFrameInspection",
  "endFooterAnswers",
  "failedCommitRequiresRecovery",
  "failedCommitTransaction",
  "frameSnapshot",
  "hitTest",
  "inputCaretAt",
  "isDisposed",
  "lastAppliedCommit",
  "lastAppliedCommitEpoch",
  "lastAppliedCommitTransaction",
  "lastFrameRevision",
  "lastFrameWarnings",
  "motionWakeDelayMicros",
  "motionWakeHeld",
  "mouseModeRestoreStatus",
  "nativeVectorGraphicsEvidence",
  "nextMotionWake",
  "outputRecoveryTransaction",
  "outputStopped",
  "paintDetached",
  "peekOutputWithProvenance",
  "pendingEvents",
  "pendingInputDeadline",
  "pendingInputEvents",
  "pendingMotion",
  "pendingOutput",
  "pendingReadyEvents",
  "pendingReadyInputEvents",
  "pollMotion",
  "presentCommit",
  "readComputedStyle",
  "readFrameInspection",
  "readStyleInspection",
  "renderCustomSurface",
  "resetHostGeometry",
  "selectStyleInspection",
  "setWakeHandler",
  "signal",
  "snapshot",
  "startMotion",
  "terminalObservation",
  "testAdvanceMotionClock",
  "waitForCommit",
  "wakeCount",
  "workerHasWork",
  "wroteAbove",
]);
const QUEUE_FULL = "SYTUI_NAPI_INVALID_STATE: native pending work queue is full (5 > 4)";
const { ENDS_FULL, SCREEN = "alternate-screen", SEED = "1" } = process.env;

let state = Number(SEED);
/** One request in two is refused, in an order that only the seed decides. */
function isRefused() {
  state = (state * 48_271) % 2_147_483_647;
  return state % 2 === 0;
}

/** The queue is full from now on, until the session is closed. */
let staysFull = false;
/** How often each method was refused. */
const refused = {};

function refuse(method, name) {
  // What an accepted request answers tells how a refused one does: some throw, some reject. This
  // one throws although it answers later.
  const throws = name === "writeTerminalSequence";
  let answersLater = false;
  refused[name] = 0;
  return function refusing(...request) {
    if (staysFull ? !this.isDisposed() : refused[name] === 0 || isRefused()) {
      refused[name] += 1;
      const error = new Error(QUEUE_FULL);
      if (answersLater) return Promise.reject(error);
      throw error;
    }
    const answer = method.apply(this, request);
    answersLater ||= !throws && answer instanceof Promise;
    return answer;
  };
}

const load = process.dlopen.bind(process);
process.dlopen = (module, ...rest) => {
  load(module, ...rest);
  const session = module.exports.NativeSession.prototype;
  for (const [name, method] of Object.entries(Object.getOwnPropertyDescriptors(session))) {
    if (NEVER_REFUSED.has(name) || typeof method.value !== "function") continue;
    Object.defineProperty(session, name, { ...method, value: refuse(method.value, name) });
  }
};

const { createElement, useState } = await import("react");
const { Scrollback, run, useApp, useClipboard, useRenderContext, useTerminalTitle } =
  await import("../dist/index.js");
const receipts = [];
/** What became of the requests that were made as the app ended. */
let late = [];
let typed = "";

/** Every Enter asks for one of everything an app can ask the terminal for. */
function Asking() {
  const app = useApp();
  const clipboard = useClipboard();
  const setTitle = useTerminalTitle();
  const { columns } = useRenderContext().viewport;
  const [round, setRound] = useState(0);
  const [draft, setDraft] = useState("");
  const ask = async () => {
    const next = round + 1;
    setRound(next);
    app.repaint();
    app.setMouseReporting(next % 2 === 0);
    app.setWorkingDirectory(`/round-${next}`);
    receipts.push(
      ...(await Promise.all([
        setTitle(`title-${next}`).then(({ set }) => set),
        clipboard.write(`copy-${next}`).then(({ ok }) => ok),
        setTitle(`later-title-${next}`).then(({ set }) => set),
      ])),
    );
    if (SCREEN === "split-footer" && next === 2) await app.clearScrollback();
    receipts.push((await app.writeSequence(`\u001b]9;round-${next}\u0007`)).written);
  };
  const endWhileFull = () => {
    staysFull = true;
    app.repaint();
    app.setWorkingDirectory("/late");
    late = [
      setTitle("late-title-1").then(({ message }) => message),
      clipboard.write("late").then(({ message }) => message),
      app.writeSequence("\u001b]9;late\u0007").then(({ message }) => message),
      SCREEN === "split-footer" ? app.clearScrollback().catch(({ message }) => message) : null,
    ];
    app.exit();
  };
  return createElement(
    "view",
    null,
    SCREEN === "split-footer"
      ? createElement(Scrollback, {
          items: Array.from({ length: round }, (_, index) => index + 1),
          children: (item) => createElement("text", { key: item }, `item-${String(item)}`),
        })
      : null,
    createElement("view", null, `sytui-ready at ${columns}`),
    // One row more each round: a footer as high as its content grows.
    Array.from({ length: round }, (_, row) => createElement("view", { key: row }, "row")),
    createElement("input", {
      autoFocus: true,
      value: draft,
      onChange: (text) => {
        typed = text;
        setDraft(text);
      },
      onKeyDown: (event) => {
        if (event.key === "Enter") void ask();
        if (event.key !== "Escape") return;
        if (ENDS_FULL) endWhileFull();
        else app.setWorkingDirectory("/round-4");
      },
    }),
  );
}

const handle = run(createElement(Asking), {
  advanced: {
    screenMode: SCREEN,
    ...(SCREEN === "split-footer"
      ? { footerHeight: "auto", resizeScrollback: "rebuild", mouseCapture: "capture" }
      : {}),
  },
});
await handle.waitUntilExit();
const report = { late: await Promise.all(late), receipts, refused, typed };
process.stdout.write(`\nsytui-report:${JSON.stringify(report)}\n`);
