import process from "node:process";
import { createElement } from "react";
import { run } from "../dist/index.js";

// Writes the keys it was given once three have arrived, and leaves.
let keys = "";
const handle = run(
  createElement("view", {
    focusable: true,
    autoFocus: true,
    onKeyDown: (event) => {
      keys += event.key;
      if (keys.length < 3) return;
      process.stdout.write(`\u001b]9;sytui-typeahead:${keys}\u0007`);
      handle.exit();
    },
  }),
);
await handle.waitUntilExit();
