import process from "node:process";
import { createElement as h, useState } from "react";

import { run, Scrollback, useApp } from "../dist/index.js";

// A split-footer app with a reply of three lines in its footer. SIGUSR2 moves the reply to Scrollback
// in one state update. With THEN it goes on AFTER_MS later: "loan" lends the terminal to an editor, and "close"
// ends the app.
const REPLY = ["reply 0", "reply 1", "reply 2"];
const lines = (texts) => texts.map((text) => h("span", { key: text }, text));
let finish = () => undefined;
let lender;
function App() {
  lender = useApp();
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
const editor = () =>
  new Promise((resolve) => {
    process.stdout.write("editor\r\n");
    setTimeout(resolve, 100);
  });
process.on("SIGUSR2", () => {
  finish();
  const { THEN, AFTER_MS } = process.env;
  if (THEN === undefined) return;
  setTimeout(
    () => void (THEN === "loan" ? lender.withTerminal(editor) : app.exit()),
    Number(AFTER_MS),
  );
});
process.on("SIGTERM", () => app.exit());
