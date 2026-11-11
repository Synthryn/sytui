import { createElement, useEffect } from "react";
import { run } from "sytui";
import { useApp } from "../src/react/index.ts";

// The commit observer runs before the frame is lowered and written, so the write waits on it.
let firstCommit;
const committed = new Promise((resolve) => (firstCommit = resolve));

function Screen() {
  const app = useApp();
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      await committed;
      // Write once the first frame is out, so the test can observe ordering.
      await new Promise((resolve) => setTimeout(resolve, 100));
      const receipt = await app.clipboard.write("copied");
      if (cancelled) return;
      // Report the receipt in-band after the write so the test sees both in order.
      process.stdout.write(`\u001b]9;sytui-clipboard:${JSON.stringify(receipt)}\u0007`);
    })();
    return () => {
      cancelled = true;
    };
  }, [app]);
  return createElement("text", null, "clipboard-qualification");
}

await run(createElement(Screen), { onCommitted: () => firstCommit() }).waitUntilExit();
