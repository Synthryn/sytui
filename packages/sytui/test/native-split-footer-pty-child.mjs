import process from "node:process";
import { createElement as h } from "react";

import { run, Scrollback, useApp } from "../dist/index.js";

// A split-footer app with two finished rows above a footer of FOOTER_ROWS rows. SIGUSR2 makes it
// leave the terminal the way ENDING names.
const rows = Number(process.env.FOOTER_ROWS);
const footer = Array.from({ length: rows }, (_, row) =>
  h("span", { key: row }, row === 0 ? `footer 0 pid ${process.pid}` : `footer ${row}`),
);
let suspend = () => undefined;
function App() {
  const app = useApp();
  suspend = () => app.suspend();
  return h(
    "div",
    { className: "flex flex-col w-full" },
    h(Scrollback, { items: ["item one", "item two"] }, (item) => h("div", { key: item }, item)),
    h("div", { className: "flex flex-col" }, footer),
  );
}
const app = run(h(App), {
  advanced: {
    interrupts: { jobControl: true },
    screenMode: "split-footer",
    footerHeight: "auto",
    footerAnchor: process.env.ANCHOR,
    exitFooter: process.env.EXIT_FOOTER,
  },
});
process.on("SIGUSR2", () => {
  if (process.env.ENDING === "suspend") {
    process.removeAllListeners("SIGUSR2");
    process.on("SIGUSR2", () => app.exit());
    suspend();
  } else if (process.env.ENDING === "error") {
    setImmediate(() => {
      throw new Error("app failed");
    });
  } else app.exit();
});
await app.waitUntilExit();
