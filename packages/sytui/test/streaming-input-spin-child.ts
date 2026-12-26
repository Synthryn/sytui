import { createSourceApp } from "../src/host-app.ts";
import { createTestFrameSource } from "./support/host-source.ts";
import { createElement } from "react";
import type { DirectKeyEvent } from "../src/direct-event-types.ts";

const RECEIPT = "\u001b]9;sytui-stream:";

const append = () => source.updateState((state) => ({ ...state, ticks: state.ticks + 1 }));
const source = createTestFrameSource({
  initialState: { ticks: 0, clicks: 0, keys: 0 },
  render: (state) => {
    // Every render asks for the next, so the app never goes idle. A microtask loop would starve
    // the event loop, and start() with it.
    setImmediate(append);
    return createElement(
      "view",
      {
        onKeyDown: (event: DirectKeyEvent) => {
          if (event.key === "c") click();
          else if (event.key === "k") press();
          else if (event.key === "q") void app.close();
        },
      },
      // The stream changes on every tick, so every frame is a new commit.
      createElement("text", { key: "stream" }, `streaming ${String(state.ticks).padStart(6, "0")}`),
      createElement(
        "view",
        { key: "go", id: "go", tabIndex: 0, onPress: click },
        createElement("text", null, "press me"),
      ),
      createElement("text", { key: "counts" }, `clicks ${state.clicks} keys ${state.keys}`),
    );
  },
});

function receipt() {
  const { ticks, clicks, keys } = source.getSnapshot();
  process.stdout.write(`${RECEIPT}${JSON.stringify({ ticks, clicks, keys })}\u0007`);
}

function click(): void {
  source.updateState((state) => ({ ...state, clicks: state.clicks + 1 }));
  receipt();
}

function press(): void {
  source.updateState((state) => ({ ...state, keys: state.keys + 1 }));
  receipt();
}

const app = createSourceApp({
  source,
  advanced: {
    externalOutputMode: "passthrough",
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
  append();
  receipt();
  const outcome = await app.run();
  if (outcome.outcome !== "closed") process.exitCode = 1;
} catch (cause) {
  process.stderr.write(
    `${cause instanceof Error ? (cause.stack ?? cause.message) : String(cause)}\n`,
  );
  process.exitCode = 1;
} finally {
  await app.close();
}
