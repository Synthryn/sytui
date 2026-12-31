import { spawn } from "node:child_process";
import { once } from "node:events";
import { writeFileSync } from "node:fs";
import { createElement as h, useEffect, useState } from "react";
import { run, useApp } from "@synthryn/sytui";

// The other program: says what it was sent, line by line, until told to stop.
const PROGRAM = `
process.on("SIGINT", () => console.log("program interrupted"));
process.stdout.on("resize", () => console.log("program sees " + process.stdout.columns));
console.log("program ready");
require("node:readline").createInterface({ input: process.stdin }).on("line", (line) => {
  console.log("program got <" + line + ">");
  if (line === "done") process.exit(0);
});
`;

let typed = "";

function Screen() {
  const app = useApp();
  const [ticks, setTicks] = useState(0);
  const [status, setStatus] = useState("idle");
  useEffect(() => {
    const timer = setInterval(() => {
      setTicks((count) => count + 1);
      app.repaint();
    }, 20);
    return () => clearInterval(timer);
  }, [app]);
  // The handler waits for the program, as an app that reads the edited file afterwards does.
  const open = async () => {
    // Long enough after the loan began, and long enough before it ends, to close on a lent terminal.
    if (process.env.SYTUI_LOAN_CLOSE_REPORT !== undefined) setTimeout(() => app.exit(), 300);
    const code = await app.withTerminal(async () => {
      const program = spawn(process.execPath, ["-e", PROGRAM], { stdio: "inherit" });
      const [exitCode] = await once(program, "close");
      return exitCode;
    });
    setStatus(`returned ${code}`);
  };
  return h(
    "div",
    { className: "flex flex-col" },
    h("div", null, `pid ${process.pid} status ${status}`),
    h("div", null, `ticks ${ticks} typed <${typed}>`),
    h("button", { autoFocus: true, onClick: open }, "Edit"),
  );
}

const app = run(h(Screen), {
  advanced: {
    onRead(receipt) {
      for (const event of receipt.events) if (event.type === "text") typed += event.text;
      if (typed.endsWith("q")) setTimeout(() => app.exit(), 0);
    },
  },
});

// A file, since nothing the app writes reaches the lent terminal.
const closeReport = process.env.SYTUI_LOAN_CLOSE_REPORT;
if (closeReport !== undefined) {
  void app.waitUntilExit().then((receipt) => writeFileSync(closeReport, receipt.close.outcome));
}
