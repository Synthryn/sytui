import process from "node:process";
import { createElement as h, useState } from "react";

import { run, Scrollback } from "../dist/index.js";

// A split-footer app with a reply of three lines in its footer. SIGUSR2 moves the reply to Scrollback
// in one state update.
const REPLY = ["reply 0", "reply 1", "reply 2"];
const lines = (texts) => texts.map((text) => h("span", { key: text }, text));
let finish = () => undefined;
function App() {
  const [{ items, live }, setState] = useState({
    items: [["first item"]],
    live: REPLY,
  });
  finish = () => setState(() => ({ items: [["first item"], REPLY], live: [] }));
  return h(
    "div",
    { className: "flex flex-col w-full" },
    h(Scrollback, { items }, (item) => h("div", { className: "flex flex-col" }, lines(item))),
    lines(live),
    h("span", null, live.length > 0 ? `status running ${process.pid}` : "status idle"),
    h("span", null, "input"),
  );
}
const app = run(h(App), {
  advanced: {
    screenMode: "split-footer",
    footerHeight: "auto",
    footerAnchor: process.env.ANCHOR,
  },
});
process.on("SIGUSR2", () => finish());
process.on("SIGTERM", () => app.exit());
