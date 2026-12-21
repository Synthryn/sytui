import { createElement as h } from "react";
import { run } from "@synthryn/sytui";

// A rounded, shadowed card and a gradient banner: rich paint that only the
// Kitty backend can show, and that cells render as solid surfaces.
const handle = run(
  h(
    "view",
    { className: "flex-col gap-1 p-1" },
    h("text", null, "kitty-qualification"),
    h(
      "view",
      { id: "card", className: "rounded-xl shadow-lg bg-surface p-1" },
      h("text", null, "card"),
    ),
    h(
      "view",
      {
        id: "banner",
        className: "rounded-2xl p-1 bg-gradient-to-r from-indigo-700 to-sky-500",
      },
      h("text", null, "banner"),
    ),
  ),
);
// `run()` starts asynchronously; give the first frames time to reach the terminal before the marker.
setTimeout(() => process.stdout.write("\u001b]9;sytui-phase:ready\u0007"), 1500);
await handle.waitUntilExit();
