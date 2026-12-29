import assert from "node:assert/strict";
import process from "node:process";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { ptySupport } from "./pty/node-pty-test-helper.mjs";
import { supportsCanonicalNodeVersion } from "../../../scripts/release/release-package-contract.mjs";

const CHILD = fileURLToPath(new URL("./typeahead-pty-child.mjs", import.meta.url));
const { nodePty, skip } = await ptySupport(supportsCanonicalNodeVersion(process.versions.node));

const moments = {
  "before the session opens": () => true,
  // The terminal never answers, so the first frame waits on the questions behind this one.
  "while the start questions are open": (output) => output.includes("\u001b[c"),
};

for (const [moment, reached] of Object.entries(moments)) {
  test(`keys typed ${moment} reach the app`, { skip, timeout: 30_000 }, async (context) => {
    const terminal = nodePty.spawn(process.execPath, [CHILD], {
      cols: 40,
      rows: 8,
      env: { ...process.env, TERM: "xterm-256color" },
    });
    context.after(() => terminal.kill());
    let output = "";
    let typed = false;
    const type = () => {
      if (typed || !reached(output)) return;
      typed = true;
      terminal.write("abc");
    };
    const exited = new Promise((resolve) => terminal.onExit(resolve));
    terminal.onData((chunk) => {
      output += chunk;
      type();
    });
    type();
    await exited;
    assert.ok(
      output.includes("\u001b]9;sytui-typeahead:abc\u0007"),
      JSON.stringify(output.slice(-400)),
    );
  });
}
