import process from "node:process";
import { createElement } from "react";
import { run } from "../dist/index.js";

// Writes the keys it was given once as many as `KEYS` have arrived, and leaves. With `QUIT` it
// calls `process.exit()` as soon as it has started.
const { KEYS = "3", QUIT, SCREEN = "alternate-screen" } = process.env;
let keys = "";
const handle = run(
  createElement("view", {
    focusable: true,
    autoFocus: true,
    onKeyDown: (event) => {
      keys += event.key;
      if (keys.length < Number(KEYS)) return;
      process.stdout.write(`\u001b]9;sytui-typeahead:${keys}\u0007`);
      handle.exit();
    },
  }),
  { advanced: { screenMode: SCREEN } },
);
if (QUIT !== undefined) process.exit(0);
await handle.waitUntilExit();
