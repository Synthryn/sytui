import { createElement as h, useEffect, useState } from "react";
import { run, useApp } from "@synthryn/sytui";

// A screen that never stops changing: every few milliseconds all of its rows are redrawn, so a
// suspend nearly always lands while a frame is being rendered, decided on or written.
let onKey = () => undefined;

function Screen() {
  const app = useApp();
  const [tick, setTick] = useState(0);
  const [typed, setTyped] = useState("");
  useEffect(() => {
    const timer = setInterval(() => setTick((value) => value + 1), 2);
    onKey = (event) => {
      if (event.type === "text") {
        if (event.text === "q") setTimeout(() => app.exit(), 0);
        else setTyped((value) => value + event.text);
        return;
      }
      if (event.type === "key" && event.key === "z" && event.modifiers.includes("ctrl")) {
        app.suspend();
      }
    };
    return () => clearInterval(timer);
  }, [app]);
  const filler = String.fromCharCode(65 + (tick % 26)).repeat(90);
  return h(
    "div",
    { style: { flexDirection: "column" } },
    h("div", null, `pid ${process.pid} wrapper ${process.ppid} typed ${typed.length}`),
    h("div", null, `tick ${tick}`),
    ...Array.from({ length: 20 }, (_, row) => h("div", { key: row }, filler)),
  );
}

run(h(Screen), {
  advanced: {
    interrupts: { enabled: false, jobControl: true },
    onRead(receipt) {
      for (const event of receipt.events) onKey(event);
    },
  },
});
