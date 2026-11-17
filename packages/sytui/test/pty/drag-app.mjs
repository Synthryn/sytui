import { appendFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { createElement, useState } from "react";
import {
  ListBox,
  ListBoxItem,
  componentThemeCss,
  run,
  useDragAndDrop,
  useRenderContext,
} from "sytui";

const tracePath = process.env.SYTUI_TEST_PTY_DRAG_TRACE;
if (tracePath === undefined)
  throw new Error("PTY drag observation path is required");

function record(value) {
  appendFileSync(tracePath, `${JSON.stringify(value)}\n`);
}

function terminalState() {
  return execFileSync("stty", ["-g"], {
    encoding: "utf8",
    stdio: ["inherit", "pipe", "pipe"],
  }).trim();
}

/** `order` with `keys` moved before or after the item `target.key`. */
function reordered(order, keys, target) {
  const taken = order.filter((id) => keys.has(id));
  const rest = order.filter((id) => !keys.has(id));
  const at = rest.indexOf(target.key);
  return rest.toSpliced(
    at + (target.dropPosition === "after" ? 1 : 0),
    0,
    ...taken,
  );
}

// Statuses stay within 20 columns: the narrow run must show them on one line.
function TaskList() {
  const [order, setOrder] = useState(["alpha", "beta"]);
  const [status, setStatus] = useState("Ready");
  const { viewport } = useRenderContext();
  const { dragAndDropHooks } = useDragAndDrop({
    getItems: (keys) => [...keys].map((key) => ({ "text/plain": String(key) })),
    onDragStart: (event) => {
      const keys = [...event.keys];
      record({ kind: "drag-start", keys });
      setStatus(`Dragging ${keys.join()}`);
    },
    onReorder: (event) => {
      const next = reordered(order, event.keys, event.target);
      record({
        kind: "reorder",
        keys: [...event.keys],
        target: event.target,
        items: next,
      });
      setOrder(next);
      setStatus(`Dropped ${[...event.keys].join()}`);
    },
    onDragEnd: (event) => {
      record({
        kind: "drag-end",
        keys: [...event.keys],
        isDropped: event.isDropped,
      });
      if (!event.isDropped) setStatus("Cancelled");
    },
  });
  return createElement(
    "view",
    { className: "flex flex-col gap-1 p-1" },
    createElement("text", null, `Order ${order.join("/")}`),
    createElement(
      "text",
      null,
      `viewport ${viewport.columns}x${viewport.rows}`,
    ),
    createElement("text", null, status),
    createElement(
      ListBox,
      {
        "aria-label": "task list",
        items: order.map((id) => ({ id })),
        dragAndDropHooks,
        autoFocus: true,
      },
      (item) =>
        createElement(
          ListBoxItem,
          { id: item.id, textValue: item.id },
          item.id,
        ),
    ),
  );
}

const initialTerminalState = terminalState();
let handle;
handle = run(createElement(TaskList), {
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
        if (event.type === "key") record({ kind: "key", key: event.key });
        if (event.type === "resize") {
          record({ kind: "resize", columns: event.columns, rows: event.rows });
        }
        if (
          (event.type === "text" && event.text === "q") ||
          (event.type === "key" && event.key === "q")
        ) {
          setTimeout(() => handle.exit(), 0);
        }
      }
    },
  },
});

try {
  const result = await handle.waitUntilExit();
  record({ kind: "run", outcome: result.outcome, error: result.error ?? null });
  if (result.outcome !== "closed")
    throw new Error(`PTY drag app ended with ${result.outcome}`);
} finally {
  record({
    kind: "restoration",
    equal: terminalState() === initialTerminalState,
  });
}
