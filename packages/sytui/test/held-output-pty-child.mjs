import { spawnSync } from "node:child_process";
import process from "node:process";
import { createElement, useEffect } from "react";
import { run, useApp } from "@synthryn/sytui";

const mode = process.env.SYTUI_TEST_HELD;

function Screen() {
  const app = useApp();
  useEffect(() => {
    setTimeout(() => {
      if (mode === "oom") {
        const kept = [];
        for (;;) kept.push(Array.from({ length: 100_000 }, () => ({})));
      }
      console.log("held-%s", "log");
      console.error("held-%s", "error");
      process.stderr.write(`held-${"stderr"}\n`);
      if (mode !== "split") {
        spawnSync("sh", ["-c", "echo held-$((6 * 7))-child >&2"], { stdio: "inherit" });
      }
      if (mode === "abort") process.abort();
      if (mode === "exit") process.exit(0);
      setTimeout(() => {
        process.stdout.write("");
        app.exit();
      }, 500);
    }, 200);
  }, []);
  return createElement("text", null, "page-up");
}

const handle = run(
  createElement(Screen),
  mode === "split" ? { advanced: { screenMode: "split-footer", footerHeight: 3 } } : {},
);
await handle.waitUntilExit();
