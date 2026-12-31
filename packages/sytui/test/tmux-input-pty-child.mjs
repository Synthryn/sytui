import process from "node:process";
import { createElement as h, useEffect, useState } from "react";

import { run, Scrollback } from "../dist/index.js";

// Prints a line every 25 ms and shows how often k was pressed as a letter. A q ends it in the middle, and
// it says then how many lines and keys there were and how late its timer was at most. REPLY_ROWS is how
// many rows of a reply stream in the footer.
const EVERY_MS = 25;
const replyRows = Number(process.env.REPLY_ROWS ?? 0);
let lines = 1;
let pressed = 0;
let timer;
let late = 0;

// The test may have been cut off before it could end this.
setTimeout(() => process.exit(1), Number(process.env.LIMIT_MS)).unref();

function App() {
  const [notes, setNotes] = useState([0]);
  const [keys, setKeys] = useState(0);
  useEffect(() => {
    let last = performance.now();
    timer = setInterval(() => {
      const now = performance.now();
      late = Math.max(late, now - last - EVERY_MS);
      last = now;
      setNotes(Array.from({ length: lines + 1 }, (_, note) => note));
      lines += 1;
    }, EVERY_MS);
    return () => clearInterval(timer);
  }, []);
  return h(
    "div",
    { className: "flex flex-col w-full" },
    h(Scrollback, { items: notes }, (note) => h("div", { key: note }, `note ${note}.`)),
    h("input", {
      autoFocus: true,
      "aria-label": "Message",
      className: "w-full",
      onKeyDown: (event) => {
        if (event.key === "q") {
          clearInterval(timer);
          app.exit();
        }
        if (event.key !== "k") return;
        pressed += 1;
        setKeys(pressed);
      },
    }),
    ...Array.from({ length: replyRows }, (_, row) =>
      h("div", { key: `reply ${row}` }, `reply ${row} at ${notes.length}`),
    ),
    h("div", null, String.fromCodePoint(65 + (keys % 26)).repeat(3)),
  );
}

const app = run(h(App), {
  advanced: {
    screenMode: "split-footer",
    footerHeight: "auto",
    resizeScrollback: "preserve",
    mouseCapture: "passthrough",
  },
});
await app.waitUntilExit();
process.stdout.write(`lines ${lines}. pressed ${pressed}. late ${Math.round(late)}.\n`);
