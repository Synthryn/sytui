import { useState, type ReactElement } from "react";
import { Box, Button, createRoot } from "@sytui/react";
import { captureFrameText, testRender } from "@sytui/testing";

function Counter(): ReactElement {
  const [count, setCount] = useState(0);
  return (
    <Box id={1n}>
      <text id={2n} text="Installed React SDK" />
      <Button
        id={3n}
        label="increment"
        commandId="counter.increment"
        onAction={() => {
          setCount((current) => current + 1);
          calls += 1;
        }}
      >
        <text id={4n} text={String(count)} />
      </Button>
      <input id={5n} value="ready" />
    </Box>
  );
}

const root = createRoot();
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
