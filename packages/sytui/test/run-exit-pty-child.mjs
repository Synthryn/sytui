import { createElement, useEffect } from "react";
import { useApp } from "@synthryn/sytui";
import { runPainted } from "./support/run-painted.mjs";

let painted;
const firstPaint = new Promise((resolve) => (painted = resolve));

function Screen() {
  const app = useApp();
  useEffect(() => {
    // The signal scenarios keep the app up until the parent kills it.
    if (process.env.SYTUI_TEST_RUN_STAY !== "1") void firstPaint.then(() => app.exit());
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
        createElement("text", null, index === 0 ? "large-list-ready" : `Row ${index}`),
        createElement("text", null, "value"),
      ),
    ),
  );
}

const handle = await runPainted(createElement(Screen));
painted();
const receipt = await handle.waitUntilExit();
process.stdout.write(`\nSYTUI_RUN_EXIT:${receipt.outcome}\n`);
