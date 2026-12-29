import {
  appendFileSync,
  closeSync,
  constants,
  existsSync,
  openSync,
  writeFileSync,
  writeSync,
} from "node:fs";
import { spawnSync } from "node:child_process";
import process from "node:process";
import { setImmediate } from "node:timers/promises";

import { createHostedApp } from "../dist/host-internal.js";
import { createElement as h, useState } from "react";
import { until } from "./support/until.mjs";

// Progress goes to a test-owned sidecar file because the terminal itself is
// the stalled channel. `live` repaints every tick; `idle` paints once and fills
// the terminal's output queue itself when the parent asks; `prefilled` fills it before the start;
// `quit` fills it to the byte when asked, then closes the app when asked again.
const sidecar = process.env.SYTUI_TEST_STALL_SIDECAR;
const mode = process.env.SYTUI_TEST_STALL_MODE ?? "live";
if (sidecar === undefined) throw new Error("SYTUI_TEST_STALL_SIDECAR is required");
writeFileSync(sidecar, `${JSON.stringify({ event: "pid", pid: process.pid })}\n`);
const record = (event, detail = {}) =>
  appendFileSync(sidecar, `${JSON.stringify({ event, at: Date.now(), ...detail })}\n`);
const asked = (request) =>
  until(new AbortController().signal, () => existsSync(`${sidecar}.${request}`));

const pixels = process.env.SYTUI_TEST_STALL_PIXELS === "1";
const ROWS = 18;
let tick = 0;
let publish = () => undefined;
function Screen() {
  const [current, setCurrent] = useState(0);
  publish = setCurrent;
  return h(
    "view",
    // A rounded border is a picture on the pixel route.
    { className: pixels ? "flex-col rounded-lg border border-slate-500" : "flex-col" },
    ...Array.from({ length: ROWS }, (_, row) =>
      h(
        "text",
        { key: row },
        `row ${String(row).padStart(2, "0")} tick ${String(current).padStart(6, "0")} ${"=".repeat(40)}`,
      ),
    ),
  );
}
// `prefilled` leaves the terminal's output queue full while the app starts, as a reader that
// stalls under load does: the startup mode writes then meet a terminal that cannot take a byte.
if (mode === "prefilled") fillTerminal();
const app = createHostedApp({
  element: h(Screen),
  // A hosted app owns no process signals, so the child hands them over as `run()` would.
  advanced: {
    interrupts: {
      jobControl: true,
      jobControlSource: process,
      jobControlStop: () => {
        process.kill(process.pid, "SIGSTOP");
        process.emit("SIGCONT");
      },
    },
  },
});
process.once("exit", () => record("exit"));
const running = app.run();
let working = true;
const stopped = () => !working;

const loop = (async () => {
  if (mode === "prefilled") {
    await app.start();
    await app.whenIdle();
    record("ready");
    return;
  }
  if (mode === "idle") {
    await app.start();
    await app.whenIdle();
    record("ready");
    await asked("fill");
    fillTerminal();
    return;
  }
  if (mode === "quit") {
    await app.start();
    await app.whenIdle();
    record("ready");
    await asked("fill");
    fillTerminal(true);
    await asked("quit");
    await app.close();
    return;
  }
  while (!stopped()) {
    await setImmediate();
    tick += 1;
    publish(tick);
    await app.whenIdle();
    // Counted only once the frame has settled, so a stalled terminal stops it.
    if (working) record("progress", { tick });
  }
})();
// Closing rejects the loop's wait before the run resolves; unhandled, Node would print it to the
// full terminal and block.
loop.catch(() => undefined);

try {
  await running;
  record("closed");
} catch (cause) {
  // A fatal-exception dump to a full terminal would block the process itself.
  record("run-error", {
    code: typeof cause?.code === "string" ? cause.code : null,
  });
  process.exit(3);
} finally {
  working = false;
  await loop.catch(() => undefined);
}

/**
 * Fill the terminal's output queue through an independent nonblocking descriptor. A terminal that
 * refuses a large write still takes a short control sequence, so `toTheByte` ends with single
 * bytes: nothing fits afterwards.
 */
function fillTerminal(toTheByte = false) {
  const name = spawnSync("tty", {
    stdio: ["inherit", "pipe", "ignore"],
    encoding: "utf8",
  }).stdout.trim();
  const descriptor = openSync(name, constants.O_WRONLY | constants.O_NONBLOCK | constants.O_NOCTTY);
  const chunk = Buffer.alloc(4096, "x");
  let bytes = 0;
  try {
    for (const piece of toTheByte ? [chunk, chunk.subarray(0, 1)] : [chunk]) {
      try {
        for (;;) {
          bytes += writeSync(descriptor, piece);
          if (bytes > 64 * 1024 * 1024) throw new Error("the terminal output queue never filled");
        }
      } catch (cause) {
        if (cause?.code !== "EAGAIN") throw cause;
      }
    }
  } finally {
    closeSync(descriptor);
  }
  record("filled", { bytes });
}
