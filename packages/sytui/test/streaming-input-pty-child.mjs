import { createHostedApp } from "sytui/_internal/host";
import { createNativeStateSource, nativeScreen } from "./pty-native-source.ts";
import { Button, Stack, Text, createActionBinding } from "sytui/ui";

const FRAME_MS = 16;
// `--spin` asks for the next frame from inside the render, the way a render feedback loop
// does: the app commits back to back and never goes idle.
const SPIN = process.argv.includes("--spin");
const RECEIPT = "\u001b]9;sytui-stream:";

const append = () => source.updateState((state) => ({ ...state, ticks: state.ticks + 1 }));
const source = createNativeStateSource({
  initialState: { ticks: 0, clicks: 0, keys: 0 },
  render: (state) => {
    if (SPIN) queueMicrotask(append);
    return Stack({
      children: [
        // The stream changes on every tick, so every frame is a new commit.
        Text({ text: `streaming ${String(state.ticks).padStart(6, "0")}` }),
        Button({
          id: "go",
          label: "press me",
          commandId: "click",
          bindings: [
            createActionBinding({
              commandId: "click",
              title: "click",
              keyboardRoutes: [{ keys: ["c"] }],
            }),
            createActionBinding({
              commandId: "key",
              title: "key",
              keyboardRoutes: [{ keys: ["k"] }],
            }),
            createActionBinding({
              commandId: "quit",
              title: "quit",
              keyboardRoutes: [{ keys: ["q"] }],
            }),
          ],
        }),
        Text({ text: `clicks ${state.clicks} keys ${state.keys}` }),
      ],
    });
  },
});

function receipt() {
  const { ticks, clicks, keys } = source.getSnapshot();
  process.stdout.write(`${RECEIPT}${JSON.stringify({ ticks, clicks, keys })}\u0007`);
}

let app;
let timer;

app = createHostedApp({
  element: nativeScreen(source),
  actions: {
    click: () => {
      source.updateState((state) => ({ ...state, clicks: state.clicks + 1 }));
      receipt();
    },
    key: () => {
      source.updateState((state) => ({ ...state, keys: state.keys + 1 }));
      receipt();
    },
    quit: () => void app.close(),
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
  },
});
try {
  await app.start();
  if (SPIN) append();
  else timer = setInterval(append, FRAME_MS);
  receipt();
  const outcome = await app.run();
  if (outcome.outcome !== "closed") process.exitCode = 1;
} catch (cause) {
  process.stderr.write(`${cause.stack ?? String(cause)}\n`);
  process.exitCode = 1;
} finally {
  clearInterval(timer);
  await app.close();
}
