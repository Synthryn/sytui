import { createElement, useEffect } from "react";
import { run, useApp } from "sytui";

// A tiny `run()` app: it renders, then leaves through useApp().exit().
function Screen() {
  const app = useApp();
  useEffect(() => {
    const timer = setTimeout(() => app.exit(), 400);
    return () => clearTimeout(timer);
  }, [app]);
  const rows = Number(process.env.SYTUI_TEST_RUN_ROWS ?? "0");
  if (rows === 0) return createElement("text", null, "run-exit-ready");
  return createElement(
    "view",
    null,
    Array.from({ length: rows }, (_, index) =>
      createElement(
        "view",
        { key: index },
        createElement(
          "text",
          null,
          index === 0 ? "large-list-ready" : `Row ${index}`,
        ),
        createElement("text", null, "value"),
      ),
    ),
  );
}

const receipt = await run(createElement(Screen)).waitUntilExit();
process.stdout.write(`\nSYTUI_RUN_EXIT:${receipt.outcome}\n`);
