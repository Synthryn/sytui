import { createElement as h, useEffect, useState } from "react";
import { run, useApp } from "@synthryn/sytui";

// An app that binds its own suspend key: the key both changes state and suspends, as a
// keybinding action would. The frame for that state change is queued when the stop returns.
let onKey = () => undefined;

function Screen() {
  const app = useApp();
  const [presses, setPresses] = useState(0);
  useEffect(() => {
    onKey = (text) => {
      if (text === "q") setTimeout(() => app.exit(), 0);
      if (text !== "z") return;
      setPresses((count) => count + 1);
      app.suspend();
    };
  }, [app]);
  return h("div", null, `pid ${process.pid} presses ${presses}`);
}

// Stopped from outside while it starts: the terminal is its own already, and nothing watches for
// SIGCONT yet.
if (process.argv.includes("--stop-at-start")) {
  const on = process.on.bind(process);
  process.on = (event, listener) => {
    if (event === "SIGCONT") {
      process.on = on;
      process.stdout.write(`pid ${process.pid} `);
      process.kill(process.pid, "SIGSTOP");
    }
    return on(event, listener);
  };
}

const split = process.argv.includes("--split-footer");
run(h(Screen), {
  advanced: {
    interrupts: { enabled: false, jobControl: true },
    ...(split ? { screenMode: "split-footer", footerHeight: "auto" } : {}),
    onRead(receipt) {
      for (const event of receipt.events) if (event.type === "text") onKey(event.text);
    },
  },
});
