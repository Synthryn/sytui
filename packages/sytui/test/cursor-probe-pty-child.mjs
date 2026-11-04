import process from "node:process";

import { createNativeSession } from "@sytui/host-node";
import { createHostedApp } from "sytui/_internal/host";
import { createNativeStateSource, nativeScreen } from "./pty-native-source.ts";
import { Stack, Text } from "sytui/ui";

// A direct route whose host declares (or withholds) cursor authority. Only the
// native CSI 6n / CUP challenge can prove absolute addressing to the terminal
// owner, which then repaints once and updates incrementally. Markers tell the
// parent which phase each following byte belongs to.
const marker = (name, detail = {}) =>
  process.stdout.write(`\u001b]9;sytui-cursor-probe:${JSON.stringify({ name, ...detail })}\u0007`);
const sleep = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds));
const authority = process.env.SYTUI_TEST_CURSOR_AUTHORITY ?? "configured";
const source = createNativeStateSource({
  initialState: { line: "000000" },
  render: (state) =>
    Stack({
      direction: "column",
      children: [Text({ text: "stable-header" }), Text({ text: state.line })],
    }),
});
const session = createNativeSession({ headless: false });
const app = createHostedApp({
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
  element: nativeScreen(source),
});
const running = app.run().then(
  () => null,
  (cause) => cause,
);
// Terminal input is read only once the first frame is out; the cursor report
// is processed in this window.
await sleep(2_000);
try {
  if (app.lastError !== undefined && app.lastError !== null) throw app.lastError;
  marker("settled");
  for (const line of ["aaaaaa", "bbbbbb"]) {
    source.updateState((state) => ({ ...state, line }));
    await app.whenIdle();
    marker(`updated-${line.at(0)}`);
  }
} catch (cause) {
  marker("rejected", { codes: failureCodes(cause), lastCode: app.lastError?.code });
} finally {
  try {
    await app.close();
  } catch {
    // A failed run already reported its cause; closing must still finish.
  }
  await running;
  source.dispose();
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
