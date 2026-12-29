import process from "node:process";
import { createElement } from "react";
import { run } from "@synthryn/sytui";

// A linear app with one field; Enter names the keys it took and ends it.
const say = (line) => process.stdout.write(`${line}\r\n`);
const keys = [];
const handle = run(
  createElement("input", {
    autoFocus: true,
    "aria-label": "Prompt",
    onKeyDown: (event) => {
      keys.push(event.key);
      if (event.key !== "Enter") return;
      say(`keys:${keys.join(",")};`);
      handle.exit();
    },
  }),
  { linear: true },
);
await handle.waitUntilExit();
say(`raw-after:${process.stdin.isRaw};`);
