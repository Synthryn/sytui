// A small styled app that keeps its Tailwind snapshot in a file, like a packed client: the first
// run compiles and saves it, later runs start from it. Measures warm start without the digest memo.
// SYTUI_STARTUP_EXTRA adds classes the saved snapshot does not cover (a snapshot miss on the first frame).
import { createElement as h } from "react";
import { run } from "@synthryn/sytui";
import { tmpdir } from "node:os";
import { join } from "node:path";

const snapshotFile = join(
  process.env.SYTUI_STARTUP_CACHE ?? tmpdir(),
  "sytui-startup-snapshot.json",
);

function App() {
  return h(
    "view",
    { className: "flex flex-col gap-1 p-2 bg-slate-800" },
    h(
      "text",
      { className: `text-sky-400 ${process.env.SYTUI_STARTUP_EXTRA ?? ""}` },
      "startup: ready",
    ),
    h(
      "view",
      { className: "flex flex-row gap-2 border border-slate-500" },
      h("text", { className: "text-slate-400" }, "left"),
      h("text", { className: "text-green-500" }, "right"),
    ),
  );
}

await run(h(App), { tailwind: { snapshotFile }, interactionOptions: { onKey: () => true } });
