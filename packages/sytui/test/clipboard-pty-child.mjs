import { createElement, useEffect } from "react";
import { useApp } from "@synthryn/sytui";
import { runPainted } from "./support/run-painted.mjs";

let painted;
const firstPaint = new Promise((resolve) => (painted = resolve));

function Screen() {
  const app = useApp();
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      // Write once the first frame is out, so the test can observe ordering.
      await firstPaint;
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

const handle = await runPainted(createElement(Screen));
painted();
await handle.waitUntilExit();
