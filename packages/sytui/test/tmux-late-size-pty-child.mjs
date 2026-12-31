import process from "node:process";
import { createElement as h, useEffect, useState } from "react";

import { run, Scrollback } from "../dist/index.js";

// A chat at rest: nothing changes in its footer, each row of which is as wide as the screen. SIGUSR1
// prints a note of each length in NOTES, SIGUSR2 ends it.
const lengths = JSON.parse(process.env.NOTES);
const { rows, ...footer } = JSON.parse(process.env.FOOTER);

// The test may have been cut off before it could end this.
setTimeout(() => process.exit(1), Number(process.env.LIMIT_MS)).unref();

function App() {
  const [prints, setPrints] = useState(0);
  const [columns, setColumns] = useState(process.stdout.columns);
  useEffect(() => {
    process.on("SIGUSR1", () => setPrints((count) => count + 1));
    process.stdout.on("resize", () => setColumns(process.stdout.columns));
  }, []);
  const notes = Array.from({ length: 20 + lengths.length * prints }, (_, note) => note);
  return h(
    "div",
    { className: "flex flex-col w-full" },
    h(Scrollback, { items: notes }, (note) =>
      h("div", { key: note }, `note${note}-${"x".repeat(lengths[note % lengths.length])}.`),
    ),
    ...Array.from({ length: rows }, (_, row) =>
      h("div", { key: row }, `input ${row} `.padEnd(columns, "~")),
    ),
  );
}

const app = run(h(App), {
  advanced: { screenMode: "split-footer", resizeScrollback: "preserve", ...footer },
});
process.once("SIGUSR2", () => app.exit());
await app.waitUntilExit();
