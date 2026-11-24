import process from "node:process";
import { createElement as h, useState } from "react";
import { run } from "../dist/index.js";

// A focusable view that reports the click and the bracketed paste it receives.
// SYTUI_TEST_MOUSE_CAPTURE forces the mouse policy (the explicit way to turn capture off).
function App() {
  const [line, setLine] = useState("modes-ready");
  return h(
    "view",
    {
      className: "flex-col",
      focusable: true,
      autoFocus: true,
      onPress: () => setLine("clicked"),
      onPaste: (event) => setLine(`pasted:${event.text}`),
    },
    h("text", null, line),
  );
}

const mouseCapture = process.env.SYTUI_TEST_MOUSE_CAPTURE;
await run(h(App), mouseCapture === undefined ? {} : { advanced: { mouseCapture } }).waitUntilExit();
