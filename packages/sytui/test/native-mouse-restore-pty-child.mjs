import { appendFileSync, readFileSync, writeFileSync } from "node:fs";
import process from "node:process";

import { CapabilityLedger, createNativeSession } from "@sytui/host-node";
import { createHostedApp } from "sytui/_internal/host";
import { createNativeStateSource, nativeScreen } from "./pty-native-source.ts";
import { Stack, Text } from "sytui/ui";
import { installInterruptHandlers } from "../dist/app-lifecycle.js";

// Native-owned mouse reporting under four lifecycles. Markers travel in the
// terminal stream so the parent can order them against the DEC mouse modes;
// the sidecar carries what a stalled terminal cannot.
//   close            ready, one pointer report, ordinary close
//   startup-failure  the first render throws, so the run never starts
//   stalled          a live view whose terminal stops draining fails closed
const mode = process.env.SYTUI_MOUSE_MODE ?? "close";
const sidecar = process.env.SYTUI_MOUSE_SIDECAR;
if (sidecar === undefined) throw new Error("SYTUI_MOUSE_SIDECAR is required");
writeFileSync(sidecar, `${JSON.stringify({ event: "pid", pid: process.pid })}\n`);
const record = (event, detail = {}) =>
  appendFileSync(sidecar, `${JSON.stringify({ event, at: Date.now(), ...detail })}\n`);
const marker = (name) => {
  record(name);
  process.stdout.write(`\u001b]9;sytui-mouse-restore:${name}\u0007`);
};
const sleep = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds));

const source = createNativeStateSource({
  initialState: { tick: 0 },
  render: (state) => {
    if (mode === "startup-failure") throw new Error("fixture render failure");
    return Stack({
      direction: "column",
      children: Array.from({ length: 12 }, (_, row) =>
        Text({ text: `row ${row} tick ${String(state.tick).padStart(6, "0")} ${"=".repeat(30)}` }),
      ),
    });
  },
});
const session = createNativeSession({ headless: false });
// The facade keeps its ledger private; capture the live instance to drive the handoff.
let ledger = null;
const ledgerSnapshot = Object.getOwnPropertyDescriptor(CapabilityLedger.prototype, "snapshot");
Object.defineProperty(CapabilityLedger.prototype, "snapshot", {
  ...ledgerSnapshot,
  get() {
    ledger ??= this;
    return ledgerSnapshot.get.call(this);
  },
});
const app = createHostedApp({
  advanced: {
    nativeSession: session,
    environment: {
      ...(mode.startsWith("hold-")
        ? {}
        : {
            dimensions: { columns: process.stdout.columns, rows: process.stdout.rows },
          }),
      inputIsTTY: true,
      noColor: false,
      outputIsTTY: true,
      platform: process.platform,
      rawModeAvailable: true,
      route: "direct",
      term: process.env.TERM ?? "xterm-256color",
      capabilities: { cursor: true, mouse: true, route: "direct" },
    },
    mouseCapture: "capture",
    onRead: (receipt) => {
      if (receipt.events?.some((event) => event?.type === "mouse")) record("pointer-read");
    },
  },
  element: nativeScreen(source),
});
const removeInterrupts = mode.startsWith("hold-") ? installInterruptHandlers(app) : () => undefined;
process.once("exit", () => record("exit"));
const running = app.run().then(
  () => null,
  (cause) => cause,
);

let outcome = "closed";
try {
  if (mode === "close") {
    await app.start();
    marker("ready");
    // The parent sends one SGR press/release; wait until the app has read it.
    while (!readEvents().includes("pointer-read")) await sleep(20);
    marker("pointer");
    await app.close();
  } else if (mode === "handoff") {
    await app.start();
    marker("ready");
    // Route handoff: the capability ledger starts a new route generation mid-run
    // while the host still holds the route it accepted at open. The next native
    // frame cannot be written against a mismatched route, so the run fails
    // closed and the native lease must be restored exactly once.
    ledger.beginRoute(ledger.snapshot.route, "2", "2");
    record("handoff-bound", { bound: app.capabilities.snapshot.routeGeneration === "2" });
    marker("handoff");
    source.updateState(() => ({ tick: 1 }));
  } else if (mode === "startup-failure") {
    await sleep(1_500);
    outcome = app.lastError === undefined || app.lastError === null ? "started" : "rejected";
    await app.close().catch(() => undefined);
  } else if (mode.startsWith("hold-")) {
    // The peer answers geometry but withholds Kitty proof until the hold expires.
    if (mode === "hold-resize") {
      await app.start();
      const commit = session.lastAppliedCommit();
      record("first-frame", {
        observation: session.terminalObservation(),
        commit: { columns: commit?.columns, rows: commit?.rows },
      });
      marker("ready");
      await app.close();
    }
  } else {
    // The view repaints until the terminal stops draining; the run then ends
    // on its own and `running` carries the failure.
    void (async () => {
      for (let tick = 1; ; tick += 1) {
        await sleep(20);
        source.updateState(() => ({ tick }));
        await app.whenIdle();
        record("progress", { tick });
      }
    })().catch(() => undefined);
  }
} catch (cause) {
  record("run-error", { code: typeof cause?.code === "string" ? cause.code : null });
  process.exit(3);
}
const failure = await running;
removeInterrupts();
record(failure === null ? "closed" : "run-error", {
  outcome,
  code: typeof failure?.code === "string" ? failure.code : null,
  message: causes(failure),
});
// A stalled terminal would block this process on its own marker write.
if (mode === "stalled") record("closed");
else marker("closed");
source.dispose();
try {
  session.dispose();
} catch (cause) {
  // Restoration is bounded: a terminal that never drains fails disposal
  // instead of wedging it. A fatal-exception dump would block on that terminal.
  record("dispose-error", { message: String(cause?.message).slice(0, 120) });
}

function readEvents() {
  try {
    return readFileSync(sidecar, "utf8")
      .split("\n")
      .filter((line) => line.length > 0)
      .map((line) => JSON.parse(line).event);
  } catch {
    return [];
  }
}

function causes(error) {
  const chain = [];
  for (
    let cause = error;
    cause !== undefined && cause !== null && chain.length < 5;
    cause = cause.cause
  ) {
    chain.push(`${cause.code ?? cause.name}: ${String(cause.message).slice(0, 160)}`);
  }
  return chain.join(" <- ");
}
