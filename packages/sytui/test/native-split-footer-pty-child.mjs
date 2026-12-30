import process from "node:process";
import { createElement as h, useEffect, useState } from "react";

import { run, Scrollback, useApp } from "../dist/index.js";

// A split-footer app with two finished rows above a footer of FOOTER_ROWS rows. SIGUSR2 makes it
// leave the terminal the way ENDING names. With REPAINT, every footer row changes all the time.
const rows = Number(process.env.FOOTER_ROWS);
function footer(tick) {
  const fill = process.env.REPAINT ? ` ${String(tick % 10).repeat(40)}` : "";
  return Array.from({ length: rows }, (_, row) =>
    h(
      "span",
      { key: row },
      `${row === 0 ? `footer 0 pid ${process.pid}` : `footer ${row}`}${fill}`,
    ),
  );
}
let suspend = () => undefined;
function App() {
  const app = useApp();
  suspend = () => app.suspend();
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (!process.env.REPAINT) return undefined;
    const timer = setInterval(() => setTick((count) => count + 1), 5);
    return () => clearInterval(timer);
  }, []);
  return h(
    "div",
    { className: "flex flex-col w-full" },
    h(Scrollback, { items: ["item one", "item two"] }, (item) => h("div", { key: item }, item)),
    h("div", { className: "flex flex-col" }, footer(tick)),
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
  } else {
    // A row printed as the app ends erases a footer that fills the screen.
    if (process.env.ENDING === "log") process.stdout.write("late row\n");
    app.exit();
  }
});
await app.waitUntilExit();
