import { appendFileSync, existsSync } from "node:fs";
import process from "node:process";
import { createElement as h, useState } from "react";
import { run, useApp } from "@synthryn/sytui";
import { fillTerminal } from "./support/fill-terminal.mjs";
import { until } from "./support/until.mjs";

// An app that is told to end while it is behind. APP says why: `slow` works on every key for a
// while; the terminal of the others takes no further byte once they are asked to fill it, `idle`
// has nothing to write then, `frame` a frame and `mouse` the mouse modes.
const { APP, SIDECAR } = process.env;
const KEY_MS = 100;
const record = (event) => appendFileSync(SIDECAR, `${event}\n`);

let app;
let type;

function Screen() {
  app = useApp();
  const [keys, setKeys] = useState("");
  type = setKeys;
  return h(
    "div",
    {
      focusable: true,
      autoFocus: true,
      onKeyDown: (event) => {
        const done = performance.now() + (APP === "slow" ? KEY_MS : 0);
        while (performance.now() < done);
        record(`key:${event.key}`);
        setKeys((before) => before + event.key);
      },
    },
    `keys:${keys}.`,
  );
}

const handle = run(h(Screen));
record(`pid:${process.pid}`);
if (APP !== "slow") {
  await until(new AbortController().signal, () => existsSync(`${SIDECAR}.fill`));
  fillTerminal(true);
  if (APP === "frame") type("x".repeat(40));
  if (APP === "mouse") app.setMouseReporting(false);
  record("full");
}
await handle.waitUntilExit();
