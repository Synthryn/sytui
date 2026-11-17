import { execFileSync } from "node:child_process";
import { appendFileSync } from "node:fs";
import { createElement } from "react";
import { componentThemeCss, run, useRenderContext } from "sytui";

const tracePath = process.env.SYTUI_TEST_PTY_RESIZE_TRACE;
if (tracePath === undefined)
  throw new Error("PTY resize observation path is required");

function record(value) {
  appendFileSync(tracePath, `${JSON.stringify(value)}\n`);
}

function terminalState() {
  return execFileSync("stty", ["-g"], {
    encoding: "utf8",
    stdio: ["inherit", "pipe", "pipe"],
  }).trim();
}

let target = null;

const phase = (name) => () => record({ kind: "action", phase: name });

function ResizeTest() {
  const { viewport } = useRenderContext();
  return createElement(
    "view",
    { className: "flex flex-col gap-1 p-1" },
    createElement(
      "text",
      null,
      `viewport ${viewport.columns}x${viewport.rows}`,
    ),
    createElement(
      "view",
      {
        ref: (handle) => {
          target = handle;
        },
        className: "px-1 bg-muted",
        onPointerDown: phase("press"),
        onPointerMove: phase("move"),
        onPointerUp: phase("release"),
        onPointerCancel: phase("cancel"),
      },
      createElement("text", null, "drag"),
    ),
  );
}

const initialTerminalState = terminalState();
let handle;
handle = run(createElement(ResizeTest), {
  tailwind: { theme: componentThemeCss() },
  advanced: {
    environment: {
      inputIsTTY: process.stdin.isTTY,
      outputIsTTY: process.stdout.isTTY,
      platform: process.platform,
      rawModeAvailable: typeof process.stdin.setRawMode === "function",
      term: process.env.TERM,
      capabilities: { route: "direct", synchronizedOutput: true },
      noColor: true,
    },
    onRead(receipt) {
      for (const event of receipt.events) {
        if (event.type === "resize") {
          record({
            kind: "resize",
            columns: event.columns,
            rows: event.rows,
            viewport: { columns: event.columns, rows: event.rows },
          });
        }
        if (event.type === "text" && event.text === "q")
          setTimeout(() => handle.exit(), 0);
      }
    },
  },
});

// The drag target is placed by the first frame: publish its rect once it is.
const placed = setInterval(() => {
  const rect = target?.getRect();
  if (rect === null || rect === undefined) return;
  clearInterval(placed);
  record({
    kind: "ready",
    rect,
    viewport: { columns: process.stdout.columns, rows: process.stdout.rows },
  });
}, 10);

try {
  const result = await handle.waitUntilExit();
  record({ kind: "run", outcome: result.outcome, error: result.error ?? null });
  if (result.outcome !== "closed")
    throw new Error(`PTY resize app ended with ${result.outcome}`);
} finally {
  clearInterval(placed);
  record({
    kind: "restoration",
    equal: terminalState() === initialTerminalState,
  });
}
