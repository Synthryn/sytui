import { createElement as h, useState } from "react";
import { run, useApp } from "@synthryn/sytui";

// An app that hands the mouse back to the terminal and takes it again while running.
let onKey = () => undefined;

function Screen() {
  const app = useApp();
  const [value, setValue] = useState("");
  const [submits, setSubmits] = useState(0);
  const [pointer, setPointer] = useState("idle");
  onKey = (text) => {
    if (text === "Q") setTimeout(() => app.exit(), 0);
    if (text === "R") {
      app.setMouseReporting(false);
      app.setMouseReporting(false);
    }
    if (text === "T") app.setMouseReporting(true);
    if (text === "Z") app.suspend();
  };
  return h(
    "div",
    { className: "flex-col" },
    h(
      "div",
      {
        onHoverStart: () => setPointer("over"),
        onHoverEnd: () => setPointer("left"),
      },
      "target",
    ),
    h("div", null, `pid ${process.pid} pointer ${pointer} submits ${submits}`),
    h("textarea", {
      autoFocus: true,
      value,
      onChange: (event) => setValue(event.target.value),
      onSubmit: () => setSubmits((count) => count + 1),
    }),
  );
}

run(h(Screen), {
  advanced: {
    interrupts: { enabled: false, jobControl: true },
    onRead(receipt) {
      for (const event of receipt.events) if (event.type === "text") onKey(event.text);
    },
  },
});
