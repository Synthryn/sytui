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

import { createHostedApp } from "sytui/_internal/host";
import { createNativeStateSource, nativeScreen } from "./pty-native-source.ts";
import { Stack, Text } from "sytui/ui";

// Progress goes to a test-owned sidecar file because the terminal itself is
// the stalled channel. `live` repaints every tick; `idle` paints once and fills
// the terminal's output queue itself when the parent asks.
const sidecar = process.env.SYTUI_STALL_SIDECAR;
const mode = process.env.SYTUI_STALL_MODE ?? "live";
if (sidecar === undefined) throw new Error("SYTUI_STALL_SIDECAR is required");
writeFileSync(sidecar, `${JSON.stringify({ event: "pid", pid: process.pid })}\n`);
const record = (event, detail = {}) =>
  appendFileSync(sidecar, `${JSON.stringify({ event, at: Date.now(), ...detail })}\n`);
const sleep = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds));

const ROWS = 18;
const source = createNativeStateSource({
  initialState: { tick: 0 },
  render: (state) =>
    Stack({
      direction: "column",
      children: Array.from({ length: ROWS }, (_, row) =>
        Text({
          text: `row ${String(row).padStart(2, "0")} tick ${String(state.tick).padStart(6, "0")} ${"=".repeat(40)}`,
        }),
      ),
    }),
});
const app = createHostedApp({ element: nativeScreen(source) });
process.once("exit", () => record("exit"));
const running = app.run();
let working = true;
const stopped = () => !working;

const loop = (async () => {
  if (mode === "idle") {
    await app.start();
    await app.whenIdle();
    record("ready");
    const fillRequest = `${sidecar}.fill`;
    while (!existsSync(fillRequest)) await sleep(20);
    fillTerminal();
    return;
  }
  while (!stopped()) {
    await sleep(20);
    source.updateState((state) => ({ tick: state.tick + 1 }));
    await app.whenIdle();
    // Counted only once the frame has settled, so a stalled terminal stops it.
    if (working) record("progress", { tick: source.getSnapshot().tick });
  }
})();

try {
  await running;
  record("closed");
} catch (cause) {
  // A fatal-exception dump to a full terminal would block the process itself.
  record("run-error", { code: typeof cause?.code === "string" ? cause.code : null });
  process.exit(3);
} finally {
  working = false;
  await loop.catch(() => undefined);
}

/** Fill the terminal's output queue through an independent nonblocking descriptor. */
function fillTerminal() {
  const name = spawnSync("tty", {
    stdio: ["inherit", "pipe", "ignore"],
    encoding: "utf8",
  }).stdout.trim();
  const descriptor = openSync(name, constants.O_WRONLY | constants.O_NONBLOCK | constants.O_NOCTTY);
  const chunk = Buffer.alloc(4096, "x");
  let bytes = 0;
  try {
    for (;;) {
      bytes += writeSync(descriptor, chunk);
      if (bytes > 64 * 1024 * 1024) throw new Error("the terminal output queue never filled");
    }
  } catch (cause) {
    if (cause?.code !== "EAGAIN") throw cause;
  } finally {
    closeSync(descriptor);
  }
  record("filled", { bytes });
}
