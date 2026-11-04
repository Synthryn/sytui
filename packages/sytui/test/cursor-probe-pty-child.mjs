import process from "node:process";

import { createNativeSession } from "@sytui/host-node";
import { createReactApp } from "sytui";
import { createNativeStateSource, nativeScreen } from "./pty-native-source.ts";
import { Stack, Text } from "sytui/ui";

// A direct route whose host declares no cursor authority: only the native
// CSI 6n / CUP challenge can admit positioned output. Markers tell the parent
// which phase each following byte belongs to.
const marker = (name, detail = {}) =>
  process.stdout.write(`\u001b]9;sytui-cursor-probe:${JSON.stringify({ name, ...detail })}\u0007`);
const source = createNativeStateSource({
  initialState: { line: "first-line" },
  render: (state) =>
    Stack({
      direction: "column",
      children: [Text({ text: "stable-header" }), Text({ text: state.line })],
    }),
});
const session = createNativeSession({ headless: false });
const app = createReactApp({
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
      // No mouse capture: stdin ingress attaches before the first frame, so the
      // peer's cursor report reaches the native session while that frame waits.
      capabilities: { route: "direct" },
    },
    nativeSession: session,
  },
  element: nativeScreen(source),
});
try {
  await app.start();
  marker("started");
  source.updateState((state) => ({ ...state, line: "second-line" }));
  await app.whenIdle();
  marker("updated");
} catch (cause) {
  marker("rejected", { codes: failureCodes(cause), lastCode: app.lastError?.code });
} finally {
  try {
    await app.close();
  } finally {
    source.dispose();
    session.dispose();
  }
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
