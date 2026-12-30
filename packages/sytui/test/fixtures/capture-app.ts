// The app `testing-pixels.test.ts` captures: a rounded box and a count of the Enter presses.
import { openSync } from "node:fs";
import { createElement as h, useState, type ReactElement } from "react";

// A descriptor can only be handed over from inside the captured process.
const signal = process.env.SYTUI_TEST_SIGNAL_FILE;
if (signal !== undefined) process.env.SYTUI_SETTLED_FD = String(openSync(signal, "a"));

export function App(): ReactElement {
  const [presses, setPresses] = useState(0);
  return h(
    "div",
    {
      autoFocus: true,
      tabIndex: 0,
      className: "flex flex-col",
      onKeyDown: (event: { key: string }) => {
        if (event.key === "Enter") setPresses(presses + 1);
      },
    },
    h("div", { className: "w-[12ch] h-2 rounded-lg bg-primary" }),
    h("div", { className: "font-mono" }, `count ${String(presses)}`),
  );
}
