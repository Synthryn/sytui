import process from "node:process";
import { createElement, useState } from "react";
import { run } from "../dist/index.js";

// Writes the keys it was given once as many as `KEYS` have arrived, and leaves. With `QUIT` it
// calls `process.exit()` as soon as it has started. `BUSY_MS` is how long the first key keeps it
// busy. With `DRAFT` it is a message box: Ctrl+C clears its text, and leaves when there is none.
const { KEYS = "3", BUSY_MS, DRAFT, QUIT, SCREEN = "alternate-screen" } = process.env;
let keys = "";

function noteKey(key) {
  if (keys === "" && BUSY_MS !== undefined) {
    const until = performance.now() + Number(BUSY_MS);
    while (performance.now() < until);
  }
  keys += key;
}

function MessageBox() {
  const [draft, setDraft] = useState("");
  const onKeyDown = (event) => {
    noteKey(event.key);
    if (!event.ctrlKey || event.key !== "c") return;
    if (draft === "") handle.exit();
    setDraft("");
  };
  return createElement(
    "view",
    null,
    "sytui-ready",
    createElement("input", { autoFocus: true, value: draft, onChange: setDraft, onKeyDown }),
  );
}

const handle = run(
  DRAFT === undefined
    ? createElement(
        "view",
        {
          focusable: true,
          autoFocus: true,
          onKeyDown: (event) => {
            noteKey(event.key);
            if (keys.length < Number(KEYS)) return;
            process.stdout.write(`\u001b]9;sytui-typeahead:${keys}\u0007`);
            handle.exit();
          },
        },
        "sytui-ready",
      )
    : createElement(MessageBox),
  { advanced: { screenMode: SCREEN, interrupts: { enabled: DRAFT === undefined } } },
);
if (QUIT !== undefined) process.exit(0);
await handle.waitUntilExit();
