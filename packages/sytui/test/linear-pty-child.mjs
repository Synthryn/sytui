import process from "node:process";
import { createElement } from "react";
import { run } from "@synthryn/sytui";

// A linear app that names each key it takes; Enter ends it.
const say = (line) => process.stdout.write(`${line}\r\n`);
const handle = run(
  createElement("input", {
    autoFocus: true,
    "aria-label": "Prompt",
    onKeyDown: (event) => {
      say(`key:${event.key};`);
      if (event.key === "Enter") handle.exit();
    },
  }),
  { linear: true },
);
await handle.waitUntilExit();
say(`raw-after:${process.stdin.isRaw};`);
