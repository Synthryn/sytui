import process from "node:process";
import { createElement as h, useState } from "react";
import { run } from "../dist/index.js";

let showLine;

function App() {
  const [line, setLine] = useState("starting");
  showLine = setLine;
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
const app = run(h(App), mouseCapture === undefined ? {} : { advanced: { mouseCapture } });
// The first frame is on screen before the app holds the mouse, and clicks until then are dropped.
await app.whenIdle();
showLine("modes-ready");
await app.waitUntilExit();
