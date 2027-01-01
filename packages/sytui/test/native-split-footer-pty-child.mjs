import process from "node:process";
import { createElement as h, useEffect, useState } from "react";

import { run, Scrollback, useApp, useRenderContext } from "../dist/index.js";

// A split-footer app with two finished rows above a footer of FOOTER_ROWS rows. SIGUSR2 makes it
// leave the terminal the way ENDING names, after adding LATE more finished rows in the same turn.
// With REPAINT, every footer row changes all the time. With BURST, SIGUSR2 instead logs that many
// lines and the app goes on. MARKS gives the finished rows shell marks, three of them with no usable
// exit code. With SHOW_ROWS, the first footer row says how many rows the app is given.
// With BUTTON, a button that counts its clicks is the last footer row.
const rows = Number(process.env.FOOTER_ROWS);
function footer(tick, given) {
  const fill = process.env.REPAINT ? ` ${String(tick % 10).repeat(40)}` : "";
  return Array.from({ length: rows }, (_, row) =>
    h(
      "span",
      { key: row },
      `${row === 0 ? `footer 0 pid ${process.pid}` : `footer ${row}`}${given}${fill}`,
    ),
  );
}
const late = Array.from({ length: Number(process.env.LATE ?? 0) }, (_, row) => `late ${row}`);
let suspend = () => undefined;
let addLate = () => undefined;
const MARKS = ["prompt", { end: -1 }, { end: null }, { end: 256 }, { end: 0 }];
const mark = (_item, index) => MARKS[index];
function Clicks() {
  const [clicks, setClicks] = useState(0);
  return h("button", { onClick: () => setClicks((count) => count + 1) }, `clicks ${clicks}`);
}
function App() {
  const app = useApp();
  suspend = () => app.suspend();
  const viewport = useRenderContext().viewport;
  const given = process.env.SHOW_ROWS ? ` rows=${viewport.rows}` : "";
  const [items, setItems] = useState(
    process.env.MARKS
      ? ["item one", "item two", "item three", "item four", "item five"]
      : ["item one", "item two"],
  );
  addLate = () => setItems((current) => [...current, ...late]);
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (!process.env.REPAINT) return undefined;
    const timer = setInterval(() => setTick((count) => count + 1), 5);
    return () => clearInterval(timer);
  }, []);
  return h(
    "div",
    { className: "flex flex-col w-full" },
    h(Scrollback, { items, ...(process.env.MARKS ? { mark } : {}) }, (item) =>
      h("div", { key: item }, item),
    ),
    h("div", { className: "flex flex-col" }, footer(tick, given), process.env.BUTTON && h(Clicks)),
  );
}
const app = run(h(App), {
  advanced: {
    interrupts: { jobControl: true },
    screenMode: "split-footer",
    ...(process.env.BUTTON ? { mouseCapture: "capture" } : {}),
    footerHeight: "auto",
    footerAnchor: process.env.ANCHOR,
    exitFooter: process.env.EXIT_FOOTER,
  },
});
process.on("SIGUSR2", () => {
  if (process.env.BURST) {
    for (let line = 0; line < Number(process.env.BURST); line += 1)
      process.stdout.write(`burst ${line}\n`);
    return;
  }
  if (late.length > 0) addLate();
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
if (process.env.ENDING === "process-exit") process.exit();
