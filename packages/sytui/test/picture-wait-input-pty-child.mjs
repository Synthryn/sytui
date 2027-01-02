// Runs in the PTY of picture-wait-input-pty.test.mjs: a button in the middle of the page opens a
// dialog of many pictures, whose own button lies over it. Each press is told, and every dialog has
// new text, so that the terminal holds none of its pictures yet.
import { appendFileSync } from "node:fs";
import process from "node:process";
import { createElement as h, useState } from "react";
import { Button, Dialog, Heading, Modal, run } from "@synthryn/sytui";

// Not through the terminal: that takes nothing while the test holds it.
const mark = (name) => appendFileSync(process.argv[2], `${name}\n`);
const LINES = Array.from({ length: 30 }, (_, index) => index);

function App() {
  const [round, setRound] = useState(0);
  const [open, setOpen] = useState(false);
  const openNext = () => {
    mark("page");
    if (!open) setRound((last) => last + 1);
    setOpen(true);
  };
  return h(
    "div",
    {
      className: "flex size-full items-center justify-center bg-background text-foreground",
      onKeyDownCapture: (event) => {
        if (event.key === "F5") mark("read");
      },
    },
    h(Button, { autoFocus: true, className: "w-40 h-5", onPress: openNext }, "Open"),
    h(
      Modal,
      { isOpen: open, onOpenChange: setOpen, className: "w-[150ch] max-w-[150ch]" },
      h(
        Dialog,
        null,
        h(Heading, { slot: "title" }, `Round ${round}`),
        h(
          "div",
          null,
          LINES.slice(15).map((line) => h(Line, { key: line, line, round })),
        ),
        h(
          Button,
          { autoFocus: true, className: "w-full h-7", onPress: () => mark("dialog") },
          "No",
        ),
        h(
          "div",
          null,
          LINES.slice(0, 15).map((line) => h(Line, { key: line, line, round })),
        ),
      ),
    ),
  );
}

function Line({ line, round }) {
  const words = Array.from({ length: 24 }, (_, word) =>
    ((line * 37 + word * 101 + round * 997) ** 2).toString(36),
  );
  return h("div", { className: "text-primary" }, words.join(" ").slice(0, 140));
}

await run(h(App), { advanced: { externalOutputMode: "passthrough" } }).waitUntilExit();
