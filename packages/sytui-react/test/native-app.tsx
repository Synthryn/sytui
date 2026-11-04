import { useState, type ReactElement } from "react";
import { createRoot } from "@sytui/react";
import { type SytuiRunReceipt } from "../../sytui/src/index.ts";
import { runSourceApp } from "../../sytui/src/host-app.ts";
import { reactRootFrameSource } from "../../sytui/src/react-root-source.ts";

function Counter(): ReactElement {
  const [count, setCount] = useState(0);
  return (
    <view
      id={1n}
      semantics={{ role: "button", name: "Increment" }}
      style={{
        interaction: { focusable: true },
        layout: {
          height: { kind: "cells", value: 1 },
          width: { kind: "cells", value: 16 },
        },
      }}
      bindings={[
        {
          commandId: "counter.increment",
          keyboardRoutes: [{ keys: ["Enter"] }],
          pointerRoutes: [{ gesture: "activate", button: "primary" }],
        },
      ]}
      onAction={(context) => {
        if (context.commandId === "counter.increment") setCount((current) => current + 1);
      }}
    >
      <text>{String(count)}</text>
    </view>
  );
}

export async function runCounter(): Promise<SytuiRunReceipt> {
  const root = createRoot();
  root.render(<Counter />);
  try {
    return await runSourceApp({ source: reactRootFrameSource(root), actions: root.actionRegistry });
  } finally {
    root.unmount();
  }
}
