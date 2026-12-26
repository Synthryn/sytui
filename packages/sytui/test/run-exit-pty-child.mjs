import { pbkdf2 } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { connect, createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createElement, useEffect, useState } from "react";
import { useApp } from "@synthryn/sytui";
import { runPainted } from "./support/run-painted.mjs";

let painted;
const firstPaint = new Promise((resolve) => (painted = resolve));

const WORK = {
  socket(finished) {
    const directory = mkdtempSync(join(tmpdir(), "sytui-run-"));
    const path = join(directory, "s");
    const server = createServer((peer) => setTimeout(() => peer.end("x"), 1000));
    server.listen(path, () => {
      connect(path).on("data", () => {
        server.close();
        rmSync(directory, { recursive: true });
        finished();
      });
    });
  },
  pbkdf2(finished) {
    pbkdf2("password", "salt", 2_000_000, 64, "sha512", finished);
  },
};

function Screen() {
  const app = useApp();
  const [done, setDone] = useState(false);
  useEffect(() => {
    // The signal scenarios keep the app up until the parent kills it.
    if (process.env.SYTUI_TEST_RUN_STAY === "1") return;
    // Work that only its own handle or thread keeps alive: a Unix socket, the thread pool.
    const work = process.env.SYTUI_TEST_RUN_WORK;
    if (work !== undefined) {
      void firstPaint.then(() => WORK[work](() => setDone(true)));
      return;
    }
    // With a delay, a pending timer is all the work the app has left.
    const delay = process.env.SYTUI_TEST_RUN_DELAY;
    void firstPaint.then(() =>
      delay === undefined ? app.exit() : setTimeout(() => app.exit(), Number(delay)),
    );
  }, [app]);
  const rows = Number(process.env.SYTUI_TEST_RUN_ROWS ?? "0");
  if (done) return createElement("text", null, "work-done");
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
// Application code ending the process itself, with the app still holding the terminal.
if (process.env.SYTUI_TEST_RUN_PROCESS_EXIT === "1") process.exit(3);
if (process.env.SYTUI_TEST_RUN_CRASH === "1") {
  setImmediate(() => {
    throw new Error("run-exit-crash");
  });
}
painted();
const receipt = await handle.waitUntilExit();
process.stdout.write(`\nSYTUI_RUN_EXIT:${receipt.outcome}\n`);
