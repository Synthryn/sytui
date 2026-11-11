import process from "node:process";

import { createElement, useState } from "react";
import { createNativeSession } from "../dist/host/index.js";
import { run } from "../dist/index.js";

// A direct route whose host declares (or withholds) cursor authority. Only the
// native CSI 6n / CUP challenge can prove absolute addressing to the terminal
// owner, which then repaints once and updates incrementally. Markers tell the
// parent which phase each following byte belongs to.
const marker = (name, detail = {}) =>
  process.stdout.write(`\u001b]9;sytui-cursor-probe:${JSON.stringify({ name, ...detail })}\u0007`);
const sleep = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds));
const authority = process.env.SYTUI_TEST_CURSOR_AUTHORITY ?? "configured";

let setLine;
function Screen() {
  const [line, update] = useState("000000");
  setLine = update;
  return createElement(
    "view",
    { className: "flex flex-col" },
    createElement("text", null, "stable-header"),
    createElement("text", null, line),
  );
}

// Resolves with the next frame the host lowers, i.e. once an update has committed.
let committed = () => undefined;
const nextCommit = () => new Promise((resolve) => (committed = resolve));

const session = createNativeSession({ headless: false });
const handle = run(createElement(Screen), {
  advanced: {
    environment: {
      dimensions: { columns: process.stdout.columns, rows: process.stdout.rows },
      inputIsTTY: true,
      noColor: false,
      outputIsTTY: true,
      platform: process.platform,
      rawModeAvailable: true,
      route: "direct",
      term: process.env.TERM ?? "xterm-256color",
      capabilities:
        authority === "configured" ? { cursor: true, route: "direct" } : { route: "direct" },
    },
    // Passthrough takes no mouse lease, keeping the run free of DEC mouse modes.
    mouseCapture: "passthrough",
    nativeSession: session,
  },
  onCommitted: () => committed(),
});
let runFailure = null;
const running = handle.waitUntilExit().then(
  () => null,
  (cause) => {
    runFailure = cause;
    return cause;
  },
);
await Promise.race([sleep(2_000), running]);
try {
  if (runFailure !== null) throw runFailure;
  marker("settled");
  for (const line of ["aaaaaa", "bbbbbb"]) {
    const commit = nextCommit();
    setLine(line);
    await Promise.race([commit, running]);
    if (runFailure !== null) throw runFailure;
    // The commit observer runs before the frame is written; let the write finish.
    await sleep(100);
    marker(`updated-${line.at(0)}`);
  }
} catch (cause) {
  marker("rejected", { codes: failureCodes(cause), lastCode: cause?.code });
} finally {
  handle.exit();
  await running;
  session.dispose();
}
marker("closed");

/** Stable error codes along an error's cause chain; messages are redacted. */
function failureCodes(error) {
  const codes = [];
  for (let depth = 0; depth < 8 && error instanceof Error; depth += 1) {
    if (typeof error.code === "string") codes.push(error.code);
    error = error.cause;
  }
  return codes;
}
