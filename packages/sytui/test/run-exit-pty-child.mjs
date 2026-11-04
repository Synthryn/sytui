import { createElement, useEffect } from "react";
import { run } from "sytui";
import { Text, useApp } from "@sytui/react";

// A tiny `run()` app: it renders, then leaves through useApp().exit().
function Screen() {
  const app = useApp();
  useEffect(() => {
    const timer = setTimeout(() => app.exit(), 400);
    return () => clearTimeout(timer);
  }, [app]);
  return Text({ text: "run-exit-ready" });
}

const receipt = await run(createElement(Screen)).waitUntilExit();
process.stdout.write(`\nSYTUI_RUN_EXIT:${receipt.outcome}\n`);
