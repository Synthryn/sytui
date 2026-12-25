// Runs in the PTY of terminal-drill-pty.test.mjs.
import process from "node:process";
import { createElement as h } from "react";
import { run } from "../dist/index.js";

const mark = (name) => process.stdout.write(`\u001b]9;sytui-drill:${name}\u0007`);
const app = run(
  h(
    "view",
    { className: "flex-col h-full" },
    h(
      "view",
      { className: "rounded-lg border bg-gradient-to-r from-indigo-700 to-sky-500" },
      h("text", null, "status"),
    ),
    h("text", null, "a longer line that wraps once the terminal is narrow enough"),
  ),
  // The marks have to reach the parent while the app is on screen.
  { advanced: { externalOutputMode: "passthrough" } },
);
await app.whenIdle();
const markSize = async () => {
  await app.whenIdle();
  mark(`${process.stdout.columns}x${process.stdout.rows}`);
};
process.stdout.on("resize", () => void markSize());
mark(`ready:${process.pid}`);
await app.waitUntilExit();
