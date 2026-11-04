import { execFileSync } from "node:child_process";
import { appendFileSync } from "node:fs";
import { createElement } from "react";
import { NativeSource } from "@sytui/react";
import { createReactApp } from "sytui";
import { Button, createActionBinding, Panel, Text } from "sytui/ui";

const tracePath = process.env.SYTUI_PTY_RESIZE_TRACE;
if (tracePath === undefined) throw new Error("PTY resize observation path is required");

function record(value) {
  appendFileSync(tracePath, `${JSON.stringify(value)}\n`);
}

function terminalState() {
  return execFileSync("stty", ["-g"], {
    encoding: "utf8",
    stdio: ["inherit", "pipe", "pipe"],
  }).trim();
}

const initialTerminalState = terminalState();
let app;
app = createReactApp({
  actions: {
    "resize.drag": async (context) => {
      await Promise.resolve();
      record({ kind: "action", phase: context.pointer?.phase ?? null });
    },
  },
  element: createElement(NativeSource, {
    source: {
      getSnapshot: () => null,
      subscribe: () => () => undefined,
      dispose: () => undefined,
      render(_state, context) {
        const viewport = context?.viewport ?? { columns: 20, rows: 24 };
        return Panel({
          id: 10n,
          label: "resize test",
          className: "col gap-1",
          children: [
            Text({ text: `viewport ${viewport.columns}x${viewport.rows}` }),
            Button({
              id: 11n,
              label: "drag",
              bindings: [
                createActionBinding({
                  actionId: 12n,
                  commandId: "resize.drag",
                  title: "resize drag",
                  pointerRoutes: [{ gesture: "drag", button: "primary" }],
                }),
              ],
              children: Text({ text: "drag" }),
            }),
          ],
        });
      },
    },
  }),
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
            viewport: app?.interaction.snapshot.viewport,
          });
        }
        if (event.type === "text" && event.text === "q") {
          setTimeout(() => {
            const close = app?.close();
            if (close !== undefined) void close;
          }, 0);
        }
      }
    },
  },
});

try {
  await app.start();
  const artifacts = app.interaction.artifacts;
  const target = artifacts?.commandTargets?.find(
    (entry) => entry.semanticCommandId === "resize.drag",
  );
  const region =
    target === undefined
      ? undefined
      : artifacts?.hitRegions.find((entry) => entry.ownerId === target.nodeId);
  if (region === undefined) throw new Error("scroll drag command region missing");
  record({ kind: "ready", rect: region.rect, viewport: app.interaction.snapshot.viewport });

  const result = await app.run();
  record({ kind: "run", outcome: result.outcome, error: result.error ?? null });
  if (result.outcome !== "closed") throw new Error(`PTY resize app ended with ${result.outcome}`);
} finally {
  await app.dispose();
  record({ kind: "restoration", equal: terminalState() === initialTerminalState });
}
