// An inline app with a menu. The first SIGUSR2 opens it, the next two print a line each and draw nothing,
// and the last closes it. Ctrl+Z stops it. PRINTED names a file that is there once a line was printed.
import console from "node:console";
import { writeFileSync } from "node:fs";
import process from "node:process";

import { createElement as h, useEffect, useState } from "react";

import { run } from "../dist/index.js";

const MENU_ROWS = 9;

function App() {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    const steps = [
      () => setOpen(true),
      () => {
        console.log("first printed line");
        if (process.env.PRINTED) writeFileSync(process.env.PRINTED, "");
      },
      () => console.log("second printed line"),
      () => setOpen(false),
    ];
    process.on("SIGUSR2", () => steps.shift()?.());
  }, []);
  const rows = open ? Array.from({ length: MENU_ROWS }, (_, row) => `menu row ${row}`) : [];
  return h(
    "div",
    { className: "flex flex-col" },
    ...rows.map((row) => h("span", { key: row }, row)),
    h("span", null, `footer of ${process.pid}`),
  );
}

run(h(App), {
  advanced: {
    interrupts: { jobControl: true },
    screenMode: "split-footer",
    footerHeight: "auto",
  },
});
