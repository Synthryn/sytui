import { createHostedApp } from "../dist/host-internal.js";
import { createElement as h, useState } from "react";

// Drives one rich scene through phases the parent counts graphics for:
// unchanged repaints, a move, and one changed surface. Markers are written
// after each phase is idle so the parent can attribute graphics bytes.
let publish = () => undefined;
function Screen() {
  const [current, setCurrent] = useState({ shifted: false, bannerEnd: "to-sky-500" });
  publish = setCurrent;
  return h(
    "view",
    { className: "flex-col gap-1 p-1" },
    current.shifted ? h("text", null, "shifted") : null,
    h(
      "view",
      { id: "card", className: "rounded-xl shadow-lg bg-surface p-1" },
      h("text", null, "card"),
    ),
    h(
      "view",
      {
        id: "banner",
        className: `rounded-2xl p-1 bg-gradient-to-r from-indigo-700 ${current.bannerEnd}`,
      },
      h("text", null, "banner"),
    ),
  );
}
const app = createHostedApp({ element: h(Screen) });
const running = app.run();
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const marker = (name) => process.stdout.write(`\u001b]9;sytui-phase:${name}\u0007`);
const update = async (next) => {
  publish((current) => ({ ...current, ...next }));
  await sleep(300);
  await app.whenIdle();
};

await app.start();
await app.whenIdle();
// The first frame paints before the graphics probes answer; wait for the repaint they cause.
await sleep(1_000);
await app.whenIdle();
marker("unchanged");
await app.invalidate();
await app.invalidate();
await app.whenIdle();
marker("moved");
await update({ shifted: true });
marker("changed");
await update({ bannerEnd: "to-green-500" });
marker("end");
await running;
