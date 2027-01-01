import { spawnSync } from "node:child_process";
import { appendFileSync, existsSync } from "node:fs";
import process from "node:process";
import { createElement as h, useEffect, useState } from "react";
import { run, useApp } from "@synthryn/sytui";
import { fillTerminal } from "./support/fill-terminal.mjs";
import { until } from "./support/until.mjs";

// An app that is told to end while it is behind. APP says why: `slow` works on every key for a
// while; the terminal of the others takes no further byte once they are asked to fill it, `idle`
// has nothing to write then, `frame` a frame and `mouse` the mouse modes. The terminal of `start`
// takes nothing before the app even starts. `queue` goes on until the engine's queue is full as well
// and refuses a frame, `queue-footer` does so in a split footer. `late` is too busy to close in the time a signal gives.
// With OWN_ENDING the app handles Ctrl+C and SIGTERM itself and ends with `exit()`.
const { APP, OWN_ENDING, SIDECAR } = process.env;
const fillsQueue = APP.startsWith("queue");
const KEY_MS = 100;
const LATE_MS = 4_000;
const work = (milliseconds) => {
  const done = performance.now() + milliseconds;
  while (performance.now() < done);
};
const forever = new AbortController().signal;
const record = (event) => appendFileSync(SIDECAR, `${event}\n`);
/** More than the engine's queue takes. */
const SEQUENCES = 5_000;
let session;
/**
 * A finished frame keeps its place in the queue until the app collects it, and the app draws the
 * next one only after that. Filled around such a frame, the queue would refuse sequences alone.
 */
const noFrameUnderway = () =>
  until(forever, () => !session.workerHasWork() && session.pendingEvents() === 0);

if (fillsQueue) {
  const load = process.dlopen.bind(process);
  process.dlopen = (module, ...rest) => {
    load(module, ...rest);
    const { prototype } = module.exports.NativeSession;
    const commit = prototype.commitWithContext;
    let refused = false;
    prototype.commitWithContext = function (...values) {
      session = this;
      try {
        return commit.apply(this, values);
      } catch (error) {
        if (!refused && String(error).includes("queue is full")) record("full");
        refused = true;
        throw error;
      }
    };
  };
}

let app;
let type;

function Screen() {
  app = useApp();
  const [keys, setKeys] = useState("");
  type = setKeys;
  useEffect(() => {
    // After the app's own listener, which starts the close. Once: the signal is raised again to end it.
    if (APP === "late") process.once("SIGTERM", () => work(LATE_MS));
  }, []);
  return h(
    "div",
    {
      focusable: true,
      autoFocus: true,
      onPaste: (event) => {
        record(`paste:${event.text}`);
      },
      onPointerDown: () => record("mouse"),
      onKeyDown: (event) => {
        if (APP === "slow") work(KEY_MS);
        if (OWN_ENDING && event.ctrlKey && event.key === "c") {
          record("own Ctrl+C");
          app.exit();
          return;
        }
        record(`key:${event.key}`);
        setKeys((before) => before + event.key);
      },
    },
    `keys:${keys}.`,
  );
}

const askedToFill = () => until(forever, () => existsSync(`${SIDECAR}.fill`));
/** Ctrl+C is a key from then on, not a signal of the terminal. */
const readsKeys = () =>
  spawnSync("stty", ["-a"], {
    stdio: ["inherit", "pipe", "ignore"],
    encoding: "utf8",
  }).stdout.includes("-isig");

record(`pid:${process.pid}`);
if (APP === "start") {
  await askedToFill();
  fillTerminal(true);
}
const handle = run(h(Screen), {
  advanced: {
    ...(APP === "queue-footer" ? { screenMode: "split-footer" } : {}),
    ...(OWN_ENDING ? { interrupts: { enabled: false } } : {}),
  },
});
if (OWN_ENDING) process.on("SIGTERM", () => app.exit());
if (APP === "start") {
  await until(forever, readsKeys);
  record("full");
} else if (APP !== "slow") {
  await askedToFill();
  if (fillsQueue) await noFrameUnderway();
  fillTerminal(true);
  if (fillsQueue) {
    // Asked for by a signal: waiting for a file would keep a process that has ended its app.
    process.once("SIGUSR2", () => app.exit());
    for (let count = 0; count < SEQUENCES; count += 1) {
      app.writeSequence(`\u001b]9;${count}\u0007`).catch(() => undefined);
    }
  }
  if (APP === "frame" || fillsQueue) type("x".repeat(40));
  if (APP === "mouse") app.setMouseReporting(false);
  if (!fillsQueue) record("full");
}
await handle.waitUntilExit();
