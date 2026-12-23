import assert from "node:assert/strict";
import process from "node:process";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { ptySupport } from "./pty/node-pty-test-helper.mjs";
import { supportsCanonicalNodeVersion } from "../../../scripts/release/release-package-contract.mjs";
import { until } from "./support/until.mjs";

const CHILD = fileURLToPath(new URL("./modal-caret-repaint-pty-child.mjs", import.meta.url));
const STARTUP_MS = 30_000;

const { nodePty, skip } = await ptySupport(supportsCanonicalNodeVersion(process.versions.node));

test(
  "a caret-only move in a modal text field does not repaint the screen",
  { timeout: STARTUP_MS + 20_000, skip },
  async (t) => {
    const { NO_COLOR: _noColor, TMUX: _tmux, SSH_CONNECTION: _ssh, ...inherited } = process.env;
    const terminal = nodePty.spawn(process.execPath, [CHILD], {
      cols: 80,
      rows: 12,
      cwd: fileURLToPath(new URL("../../..", import.meta.url)),
      env: { ...inherited, COLORTERM: "truecolor", TERM: "xterm-256color" },
      name: "xterm-256color",
    });
    // The terminal supports synchronized output (DECRQM 2026 answers "reset", i.e. available).
    const replies = [
      ["\u001b[?2026$p", "\u001b[?2026;2$y"],
      ["\u001b[6n", "\u001b[3;4R"],
      ["\u001b[c", "\u001b[?62;22c"],
    ].map(([query, reply]) => ({ query, reply, answered: 0 }));
    let output = "";
    terminal.onData((chunk) => {
      output += chunk;
      // Counted over all output: a query can be split across two chunks.
      for (const entry of replies) {
        for (; entry.answered < output.split(entry.query).length - 1; entry.answered += 1) {
          terminal.write(entry.reply);
        }
      }
    });
    const wait = (condition, what) =>
      until(t.signal, condition, () => `${what}: ${JSON.stringify(output.slice(-3000))}`);
    try {
      await wait(() => output.includes("\u001b]9;sytui-phase:ready\u0007"), "no first frame");
      assert.ok(output.includes("\u001b[?25h"), "the focused field in the modal shows no caret");
      const settled = output.length;
      terminal.write("\u001b[D");
      await wait(() => output.length > settled, "the caret move wrote nothing");
      // The edit reports after its frame, so everything the caret move wrote is in by then.
      terminal.write("Z");
      const edit = await wait(
        () => /\]9;sytui-value:(\w*)\W/u.exec(output),
        "no frame after the edit",
      );
      assert.equal(edit[1], "abZc", "the caret did not move left");
      const moved = output.slice(settled);
      assert.ok(
        !moved.includes("\u001b[2J"),
        `caret move cleared the screen: ${JSON.stringify(moved)}`,
      );
    } finally {
      terminal.kill();
    }
  },
);
