// Runs in the PTY of odd-cell-size-pty.test.mjs: draws boxes that become pictures and exits the
// run by printing a mark once the app has stopped writing.
import { existsSync } from "node:fs";
import { createElement as h } from "react";
import { run } from "@synthryn/sytui";
import { until } from "./support/until.mjs";

const box = (key, className, label) => h("view", { key, className }, h("text", null, label));
const app = run(
  h(
    "view",
    { className: "flex flex-col gap-1 p-1 h-full" },
    box("gradient", "w-48 h-5 rounded-2xl bg-gradient-to-r from-indigo-700 to-sky-500", ""),
    box("ring", "w-32 rounded-lg ring-2 ring-sky-500 bg-slate-800 p-1", "Ring"),
    box("border", "w-32 rounded-xl border-4 border-amber-500 p-1", "Border"),
    box("shadow", "w-32 rounded-md shadow-lg bg-slate-700 p-2", "Shadow"),
    h("span", { key: "sans", className: "font-sans text-2xl text-white" }, "Proportional"),
  ),
  // The marks have to reach the parent while the app is on screen.
  { advanced: { externalOutputMode: "passthrough" } },
);
const mark = (type) => process.stdout.write(`\u001b]7777;${type}\u0007`);
// The parent answers F12 if the app wrote nothing since the last mark, F11 otherwise.
const answer = () =>
  new Promise((resolve) => {
    const receive = (data) => {
      const text = String(data);
      const quiet = text.includes("\u001b[24~");
      if (!quiet && !text.includes("\u001b[23~")) return;
      process.stdin.removeListener("data", receive);
      resolve(quiet);
    };
    process.stdin.on("data", receive);
    mark("sync");
  });
// The first frame paints before the graphics probes answer; the parent owns the time limit.
await until(new AbortController().signal, () => existsSync(process.env.SYTUI_TEST_PHASE_GATE));
for (let quiet = false; !quiet;) {
  await app.whenIdle();
  quiet = await answer();
}
mark("done");
