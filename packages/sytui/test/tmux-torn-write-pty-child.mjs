import process from "node:process";
import { createElement as h, useEffect, useState } from "react";

import { run, Scrollback } from "../dist/index.js";

// A chat as small as it can be: a prompt, notes that are printed all the time, and a reply that
// grows in the footer and is printed when SIGUSR2 comes. Every row of the reply changes all the time.
// SIGUSR1 stops the notes, and the next one has them go on.
const REPLY_ROWS = Number(process.env.REPLY_ROWS);
const reply = Array.from({ length: REPLY_ROWS }, (_, row) => `reply ${row}`);

let quiet = false;
process.on("SIGUSR1", () => {
  quiet = !quiet;
});

// The test may have been cut off before it could end this.
setTimeout(() => process.exit(1), Number(process.env.LIMIT_MS)).unref();

function App() {
  const [tick, setTick] = useState(0);
  const [noted, setNoted] = useState(0);
  const [done, setDone] = useState(false);
  useEffect(() => {
    const timer = setInterval(() => {
      setTick((count) => count + 1);
      if (!quiet) setNoted((count) => count + 1);
    }, 5);
    process.once("SIGUSR2", () => {
      clearInterval(timer);
      setDone(true);
    });
    return () => clearInterval(timer);
  }, []);
  const notes = Array.from({ length: 5 + Math.floor(noted / 40) }, (_, note) => `note ${note}`);
  const shown = done ? [] : reply.slice(0, Math.floor(tick / 2));
  return h(
    "div",
    { className: "flex flex-col w-full" },
    h(Scrollback, { items: ["prompt 0", ...notes, ...(done ? [...reply, "end 0"] : [])] }, (item) =>
      h("div", { key: item }, item),
    ),
    ...shown.map((line, row) => h("div", { key: row }, `draft ${row} ${"~".repeat(tick % 20)}`)),
    h("div", null, done ? "input done" : "input"),
  );
}

await run(h(App), {
  advanced: { screenMode: "split-footer", footerHeight: "auto", resizeScrollback: "preserve" },
}).waitUntilExit();
