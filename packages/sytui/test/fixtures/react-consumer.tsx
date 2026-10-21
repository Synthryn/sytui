/** @jsxImportSource @sytui/react */
import { useState, type ReactElement } from "react";
import { createRoot } from "@sytui/react";
import { captureFrameText, testRender } from "@sytui/testing";

let increment = (): void => {
  throw new Error("counter is not mounted");
};

function Counter(): ReactElement {
  const [count, setCount] = useState(0);
  increment = (): void => {
    setCount((current) => current + 1);
  };
  return (
    <view id={1n}>
      <text id={2n} text="Installed React SDK" />
      <view
        id={3n}
        style={{ interaction: { focusable: true } }}
        semantics={{ role: "button", name: "increment" }}
        bindings={[{ commandId: "counter.increment", keyboardRoutes: [{ keys: ["Enter"] }] }]}
      >
        <text id={4n} text={String(count)} />
      </view>
      <input id={5n} value="ready" />
    </view>
  );
}

const root = createRoot({
  actions: {
    "counter.increment": () => {
      increment();
      calls += 1;
    },
  },
});
let calls = 0;
root.render(<Counter />);
const renderer = testRender(root.source, {
  viewport: { columns: 40, rows: 8 },
  focusedNodeId: 3n,
  actionRegistry: root.actionRegistry,
});
try {
  if (!captureFrameText(renderer.output.frame).includes("Installed React SDK")) {
    throw new Error("React TSX did not reach the native rendered frame");
  }
  const pressed = await renderer.user.keyboard("Enter");
  if (!pressed.ok || calls !== 1)
    throw new Error("installed React action binding did not dispatch");
  root.flush();
  await renderer.flush();
  if (!captureFrameText(renderer.output.frame).includes("1")) {
    throw new Error("React state update did not reach the native frame");
  }
} finally {
  renderer.dispose();
  root.unmount();
}
