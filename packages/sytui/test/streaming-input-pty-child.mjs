import { createElement as h, useEffect, useState } from "react";
import { Button, Text } from "../dist/index.js";
import { createHostedApp } from "../dist/host-internal.js";

const FRAME_MS = 16;
// `--spin` asks for the next frame from inside the render, the way a render feedback loop
// does: the app commits back to back and never goes idle.
const SPIN = process.argv.includes("--spin");
const RECEIPT = "\u001b]9;sytui-stream:";

// The latest committed counters, for the in-band receipts; React state drives the frames.
const counters = { ticks: 0, clicks: 0, keys: 0 };
let publish = () => undefined;
const update = (key) => {
  counters[key] += 1;
  publish({ ...counters });
};

function receipt() {
  process.stdout.write(`${RECEIPT}${JSON.stringify(counters)}\u0007`);
}

function Screen() {
  const [state, setState] = useState(counters);
  publish = setState;
  // A commit that asks for the next one never lets the app go idle; the macrotask hop keeps
  // React's nested-update guard out of it.
  useEffect(() => {
    if (!SPIN) return undefined;
    const next = setImmediate(() => update("ticks"));
    return () => clearImmediate(next);
  });
  return h(
    "view",
    { className: "flex-col" },
    // The stream changes on every tick, so every frame is a new commit.
    h(Text, null, `streaming ${String(state.ticks).padStart(6, "0")}`),
    h(
      Button,
      {
        id: "go",
        autoFocus: true,
        onPress: () => {
          update("clicks");
          receipt();
        },
        onKeyDown: (event) => {
          if (event.key === "k") {
            update("keys");
            receipt();
          } else if (event.key === "q") void app.close();
          else event.continuePropagation();
        },
      },
      "press me",
    ),
    h(Text, null, `clicks ${state.clicks} keys ${state.keys}`),
  );
}

let app;
let timer;

app = createHostedApp({
  element: h(Screen),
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
  if (!SPIN) timer = setInterval(() => update("ticks"), FRAME_MS);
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
