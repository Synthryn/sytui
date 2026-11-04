import assert from "node:assert/strict";
import { createHostedApp } from "sytui/_internal/host";
import { createNativeStateSource, nativeScreen } from "./pty-native-source.ts";
import { Button, ConfirmDialog, Stack, Text, createActionBinding } from "sytui/ui";

const source = createNativeStateSource({
  initialState: { open: false, cancelled: false },
  render: (state) =>
    state.open
      ? ConfirmDialog({
          id: "confirmation",
          columns: 20,
          open: true,
          title: "Confirm change",
          message: "Apply change?",
          cancelCommandId: "cancel",
        })
      : Stack({
          children: [
            Button({
              id: "open",
              label: "open confirmation",
              commandId: "open",
              bindings: [
                createActionBinding({
                  commandId: "open",
                  title: "open",
                  keyboardRoutes: [{ keys: ["o"] }],
                }),
              ],
            }),
            Text({ text: state.cancelled ? "cancelled" : "ready" }),
          ],
        }),
});
const initialListeners = process.stdin.listenerCount("data");
let app;
let readTail = Promise.resolve();
function fail(cause) {
  process.stderr.write(`${cause.stack ?? String(cause)}\n`);
  process.exitCode = 1;
}
app = createHostedApp({
  element: nativeScreen(source),
  actions: {
    open: () => source.setState({ open: true, cancelled: false }),
    cancel: () => source.setState({ open: false, cancelled: true }),
  },
  advanced: {
    environment: {
      inputIsTTY: true,
      outputIsTTY: true,
      rawModeAvailable: true,
      platform: process.platform,
      term: "xterm-256color",
      capabilities: { route: "direct", synchronizedOutput: true },
    },
    mouseCapture: "capture",
    onRead: (receipt) => {
      readTail = readTail.then(async () => {
        await app.whenIdle();
        const state = source.getSnapshot();
        process.stdout.write(
          `\u001b]9;sytui-confirm:${state.open ? "open" : state.cancelled ? "cancelled" : "ready"}\u0007`,
        );
        if (
          receipt.events.some((event) =>
            event.type === "text" ? event.text === "q" : event.type === "key" && event.key === "q",
          )
        )
          await app.close();
        return undefined;
      });
      void readTail.catch(fail);
    },
  },
});
try {
  await app.start();
  process.stdout.write("\u001b]9;sytui-confirm:ready\u0007");
  const receipt = await app.run();
  await readTail;
  assert.equal(receipt.outcome, "closed", JSON.stringify(receipt));
} catch (cause) {
  fail(cause);
} finally {
  await app.close();
  assert.equal(process.stdin.listenerCount("data"), initialListeners);
}
