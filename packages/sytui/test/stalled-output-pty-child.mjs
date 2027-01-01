import { spawnSync } from "node:child_process";
import { appendFileSync, existsSync, writeFileSync } from "node:fs";
import process from "node:process";
import { setImmediate, setTimeout as sleep } from "node:timers/promises";

import { createHostedApp } from "../dist/host-internal.js";
import { createElement as h, useState } from "react";
import { fillTerminal } from "./support/fill-terminal.mjs";
import { until } from "./support/until.mjs";

// Progress goes to a test-owned sidecar file because the terminal itself is
// the stalled channel. `live` repaints every tick; `storm` also does, and writes a sequence every
// time, all without waiting for the terminal; `idle` paints once and fills
// the terminal's output queue itself when the parent asks; `prefilled` fills it before the start,
// and `blocked` does so to the byte, so that no frame ever gets out;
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
if (process.env.SYTUI_TEST_STALL_REFUSES_SIGNALS === "1") {
  // As the engine refuses every input while a failed frame has not been drawn again.
  const load = process.dlopen.bind(process);
  process.dlopen = (module, ...rest) => {
    load(module, ...rest);
    module.exports.NativeSession.prototype.signal = () => {
      record("signal-refused");
      throw new Error("SYTUI_NAPI_INVALID_STATE: no input now");
    };
  };
}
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
if (mode === "prefilled") record("filled", { bytes: fillTerminal() });
if (mode === "blocked") record("filled", { bytes: fillTerminal(true) });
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
if (mode === "blocked") {
  // From here on Ctrl+C is a key and no longer a signal of the terminal. The engine sets the mode
  // itself, so only the terminal knows.
  void until(new AbortController().signal, () =>
    spawnSync("stty", ["-a"], {
      stdio: ["inherit", "pipe", "ignore"],
      encoding: "utf8",
    }).stdout.includes("-icanon"),
  ).then(() => record("raw"));
}
let working = true;
const stopped = () => !working;

const loop = (async () => {
  if (mode === "prefilled" || mode === "blocked") {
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
    record("filled", { bytes: fillTerminal() });
    return;
  }
  if (mode === "quit") {
    await app.start();
    await app.whenIdle();
    record("ready");
    await asked("fill");
    record("filled", { bytes: fillTerminal(true) });
    await asked("quit");
    await app.close();
    return;
  }
  while (!stopped()) {
    if (mode === "storm") {
      // lint-tests-allow no-real-sleep: the pace of an app that does not wait for its terminal
      await sleep(5);
      tick += 1;
      publish(tick);
      app.writeSequence(`\u001b]9;${tick}\u0007`).catch(() => undefined);
      record("progress", { tick });
      continue;
    }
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
