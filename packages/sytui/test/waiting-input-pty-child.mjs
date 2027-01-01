import process from "node:process";
import { createElement, useState } from "react";
import { createTimingSource } from "../dist/console/timing.js";
import { createDirectAppAssembly } from "../dist/direct-app-assembly.js";
import { createSourceApp } from "../dist/host-app.js";

/** Each key costs this much, so a few kilobytes of them keep the app busy, one short piece at a time. */
const KEY_MS = 0.5;

const timing = createTimingSource();
const waiting = () => timing.read({ kind: "frames", limit: 0 }).at(-1);
/** What a viewer would have read between the app's own work, until Ctrl+C reached the app. */
const stuck = [];
let keys = 0;
let after = null;

function Busy() {
  const [shown, setShown] = useState(0);
  return createElement(
    "div",
    {
      autoFocus: true,
      tabIndex: 0,
      // The app takes Ctrl+C as a key, so that it is still there to be asked afterwards.
      rawInterrupt: true,
      onKeyDown: (event) => {
        if (event.ctrlKey && event.key === "c") {
          after = new Promise((resolve) => setImmediate(() => resolve(waiting())));
          return;
        }
        const until = performance.now() + KEY_MS;
        while (performance.now() < until);
        keys += 1;
        setShown(keys);
      },
    },
    `sytui-ready ${shown}`,
  );
}

const assembly = createDirectAppAssembly({ profile: timing.profile(null) });
assembly.render(createElement(Busy));
const app = createSourceApp({
  actions: assembly.actionRegistry,
  source: assembly.source,
  console: {
    profile: (own) => timing.profile(own),
    attach: (view) => timing.attach(view),
    started: () => undefined,
    committed: (commit) => timing.committed(commit),
    resized: (columns, rows) => timing.resized(columns, rows),
    close: () => timing.close(),
  },
});
const running = app.run();
async function report() {
  const last = await after;
  assembly.unmount();
  await app.close();
  await running;
  process.stdout.write(`\nsytui-report:${JSON.stringify({ after: last, keys, stuck })}\n`);
}

const look = setInterval(() => {
  if (after === null) {
    stuck.push(waiting());
    return;
  }
  clearInterval(look);
  void report();
}, 1);
