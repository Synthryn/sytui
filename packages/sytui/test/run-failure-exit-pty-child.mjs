import { createElement, useEffect } from "react";
import { run } from "@synthryn/sytui";

const kind = process.env.SYTUI_TEST_FAILURE;

function Screen() {
  useEffect(() => {
    if (kind === "effect") throw new Error("boom in an effect");
    if (kind === "timer") {
      setTimeout(() => {
        throw new Error("boom in a timer");
      }, 50);
    }
    if (kind === "rejection") {
      setTimeout(() => void Promise.reject(new Error("boom in a promise")), 50);
    }
  }, []);
  if (kind === "render") throw new Error("boom in a render");
  if (kind === "bound") {
    return createElement(
      "view",
      null,
      Array.from({ length: 65_536 }, (_, index) => createElement("text", { key: index }, "row")),
    );
  }
  return createElement("text", null, "up");
}

const handle = run(
  createElement(Screen),
  // Turning Ctrl+C handling off must not turn off the handling of uncaught errors.
  kind === "timer" ? { advanced: { interrupts: { enabled: false } } } : {},
);
if (process.env.SYTUI_TEST_AWAIT === "1") {
  // Uncaught on purpose: the rejection ends the process as it does for an app that only awaits.
  await handle.waitUntilExit();
}
