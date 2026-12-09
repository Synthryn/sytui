import { writeSync } from "node:fs";
import process from "node:process";

import { createNativeSession } from "../dist/host/index.js";
import { createHostedApp } from "../dist/host-internal.js";
import { createElement as h } from "react";

// A native-owned split-footer app: it prints two finished rows above the footer, grows the
// footer, then leaves with the footer on screen.
const FOOTER_ROWS = 3;
const session = createNativeSession({ headless: false, splitFooterRows: FOOTER_ROWS });
const app = createHostedApp({
  advanced: {
    nativeSession: session,
    screenMode: "split-footer",
    footerHeight: FOOTER_ROWS,
    environment: {
      dimensions: { columns: process.stdout.columns, rows: process.stdout.rows },
      inputIsTTY: true,
      noColor: false,
      outputIsTTY: true,
      platform: process.platform,
      rawModeAvailable: true,
      route: "direct",
      term: process.env.TERM ?? "xterm-256color",
      capabilities: { cursor: true, mouse: true, route: "direct" },
    },
  },
  element: h("text", null, "footer-ready"),
});
const running = app.run();
await app.start();
await session.writeAbove(["above-one", "above-two"]);
await app.whenIdle();
await app.close();
await running;
writeSync(1, "SYTUI_SPLIT_EXIT:closed\n");
