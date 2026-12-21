import assert from "node:assert/strict";
import process from "node:process";
import { createElement, useState } from "react";
import { Button, Dialog, Heading, Modal, Text, run } from "@synthryn/sytui";

// `o` opens the confirmation, Escape cancels it, `q` quits. Markers travel in the
// terminal stream after each state change has been committed.
const marker = (name) => process.stdout.write(`\u001b]9;sytui-confirm:${name}\u0007`);
// A marker is sent once the frame that shows its state has been committed and written.
let pending = "ready";
const announce = (name) => {
  pending = name;
};
const initialListeners = process.stdin.listenerCount("data");

let handle;
let setState;
function Screen() {
  const [state, update] = useState({ open: false, cancelled: false });
  setState = update;
  return createElement(
    "view",
    { className: "flex flex-col" },
    createElement(Button, { id: "open", autoFocus: true }, "open confirmation"),
    createElement(Text, null, state.cancelled ? "cancelled" : "ready"),
    createElement(
      Modal,
      {
        isOpen: state.open,
        onOpenChange: (open) => {
          announce(open ? "open" : "cancelled");
          update({ open, cancelled: !open });
        },
      },
      createElement(
        Dialog,
        { role: "alertdialog", "aria-label": "Confirm change" },
        createElement(Heading, { slot: "title" }, "Confirm change"),
        createElement(Text, null, "Apply change?"),
      ),
    ),
  );
}

try {
  handle = run(createElement(Screen), {
    keymap: [
      { id: "open", title: "open", source: "application", keys: "o" },
      { id: "quit", title: "quit", source: "application", keys: "q" },
    ],
    actions: {
      open: () => {
        announce("open");
        setState({ open: true, cancelled: false });
      },
      quit: () => handle.exit(),
    },
    onCommitted: () => {
      const name = pending;
      if (name === null) return;
      pending = null;
      setTimeout(() => marker(name), 100);
    },
    advanced: {
      environment: {
        inputIsTTY: true,
        outputIsTTY: true,
        rawModeAvailable: true,
        platform: process.platform,
        term: "xterm-256color",
        capabilities: { route: "direct", synchronizedOutput: true },
      },
      mouseCapture: "capture",
    },
  });
  const receipt = await handle.waitUntilExit();
  assert.equal(receipt.outcome, "closed", JSON.stringify(receipt));
} catch (cause) {
  process.stderr.write(`${cause.stack ?? String(cause)}\n`);
  process.exitCode = 1;
} finally {
  assert.equal(process.stdin.listenerCount("data"), initialListeners);
}
