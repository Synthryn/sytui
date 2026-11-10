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
const { COMPONENT_DOCS } = await import("sytui/_internal/docs");
const nodePty = await loadGuardedNodePty();

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

void test(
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
    await until("Picks a number or a range");
    await until("Examples");
    // The page is taller than the terminal: wheel it down to the Source section, then click.
    terminal.write("\u001b[<65;60;15M".repeat(300));
    await until("Copy source");
    await wait(1500);
    const rows = model.snapshot();
    const row = rows.findIndex((line) => line.includes("Copy source"));
    const column = rows[row].indexOf("Copy source") + 1;
    terminal.write(`\u001b[<0;${column + 1};${row + 1}M\u001b[<0;${column + 1};${row + 1}m`);
    await until("Copied");
    const source = COMPONENT_DOCS.find((doc) => doc.slug === "slider")?.source;
    assert.ok(source, "the Slider doc has a source");
    const sequence = `\u001b]52;c;${Buffer.from(source).toString("base64")}\u0007`;
    assert.ok(output.includes(sequence), "Copy source emits the exact OSC 52 sequence");
    terminal.write("\u0003");
    const { exitCode } = await exited;
    assert.equal(exitCode, 0);
    assert.ok(output.includes("\u001b[?1049h") && output.includes("\u001b[?1049l"));
  },
);
