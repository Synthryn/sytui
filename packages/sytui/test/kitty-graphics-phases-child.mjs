import { existsSync } from "node:fs";
import { createHostedApp } from "../dist/host-internal.js";
import { createElement as h, useEffect, useState } from "react";
import { until } from "./support/until.mjs";

// Drives one rich scene through phases the parent counts graphics for:
// unchanged repaints, a move, and one changed surface. Markers are written
// after each phase is idle so the parent can attribute graphics bytes.
let publish = () => undefined;
let committed = () => undefined;
function Screen() {
  const [current, setCurrent] = useState({ shifted: false, bannerEnd: "to-sky-500" });
  publish = setCurrent;
  useEffect(() => committed());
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
const app = createHostedApp({
  element: h(Screen),
  advanced: { externalOutputMode: "passthrough" },
});
const running = app.run();
const marker = (name) => process.stdout.write(`\u001b]9;sytui-phase:${name}\u0007`);
const update = async (next) => {
  const commit = new Promise((resolve) => (committed = resolve));
  publish((current) => ({ ...current, ...next }));
  await commit;
  await app.whenIdle();
};

await app.start();
await app.whenIdle();
// The first frame paints before the graphics probes answer. The parent creates the gate file once
// it has received the upload of the repaint they cause.
// The parent owns the time limit and kills this child.
await until(new AbortController().signal, () => existsSync(process.env.SYTUI_TEST_PHASE_GATE));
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
