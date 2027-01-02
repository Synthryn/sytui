import { openSync } from "node:fs";
import process from "node:process";
import { text } from "node:stream/consumers";
import { ReadStream, WriteStream } from "node:tty";
import { createElement as h } from "react";
import { run, useApp } from "@synthryn/sytui";

// A picker in the middle of a pipeline: it reads its rows from standard input, prints what was
// picked to standard output, and draws on the terminal it opens itself.
const rows = await text(process.stdin);

function Picker() {
  const app = useApp();
  if (process.env.SYTUI_TEST_FAILS === "1") throw new Error("boom in a render");
  return h(
    "div",
    { focusable: true, autoFocus: true, onKeyDown: ({ key }) => key === "q" && app.exit() },
    `pid ${process.pid} picks ${rows}`,
  );
}

const input = new ReadStream(openSync("/dev/tty", "r"));
const output = new WriteStream(openSync("/dev/tty", "w"));
const handle = run(h(Picker), { advanced: { input, output } });
if (process.env.SYTUI_TEST_FAILS === "1") {
  // Nobody waits for the app. Node goes on reading a paused terminal stream, which alone would
  // keep the process.
  input.unref();
} else {
  await handle.waitUntilExit();
  input.destroy();
  process.stdout.write(`picked ${rows}`);
}
