import assert from "node:assert/strict";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { test } from "node:test";
import { createTerminalModel } from "./terminal-model.mjs";
import { loadGuardedNodePty } from "../../sytui-pty-smoke/test/node-pty-test-helper.mjs";

const ROOT = fileURLToPath(new URL("../", import.meta.url));
const COLUMNS = 80;
const ROWS = 32;
const nodePty = await loadGuardedNodePty();

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

test(
  "renders the docs, opens a page from the filter and exits cleanly",
  { timeout: 40_000, skip: nodePty === null ? "node-pty unavailable" : false },
  async () => {
    const terminal = nodePty.spawn(process.execPath, [join("dist", "main.js")], {
      cols: COLUMNS,
      rows: ROWS,
      cwd: ROOT,
      env: { ...process.env, TERM: "xterm-256color" },
      name: "xterm-256color",
    });
    const model = createTerminalModel(COLUMNS, ROWS);
    let output = "";
    terminal.onData((chunk) => {
      output += chunk;
      model.replay(chunk);
    });
    const exited = new Promise((resolve) => terminal.onExit(resolve));
    const until = async (text) => {
      for (let i = 0; i < 300; i += 1) {
        if (model.snapshot().join("\n").includes(text)) return;
        await wait(100);
      }
      throw new Error(`never showed ${text}: ${model.snapshot().join("\n")}`);
    };
    await until("SyTUI showcase");
    await until("Actions");
    for (const key of ["s", "l", "\r"]) {
      terminal.write(key);
      await wait(150);
    }
    await until("Slider");
    await until("Props");
    terminal.write("\u0003");
    const { exitCode } = await exited;
    assert.equal(exitCode, 0);
    assert.ok(output.includes("\u001b[?1049h") && output.includes("\u001b[?1049l"));
  },
);
