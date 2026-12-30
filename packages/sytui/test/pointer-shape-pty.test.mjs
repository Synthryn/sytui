import assert from "node:assert/strict";
import process from "node:process";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { ptySupport } from "./pty/node-pty-test-helper.mjs";
import { supportsCanonicalNodeVersion } from "../../../scripts/release/release-package-contract.mjs";
import { until } from "./support/until.mjs";

const CHILD = fileURLToPath(new URL("./pointer-shape-pty-child.mjs", import.meta.url));
const QUERY = "\u001b]22;?__current__\u001b\\";
/** Primary device attributes, which ends each batch of questions the app asks. */
const ATTRIBUTES = "\u001b[c";
const { nodePty, skip } = await ptySupport(supportsCanonicalNodeVersion(process.versions.node));

test(
  "the pointer is a hand on a link, a beam on a field and not-allowed on a disabled button",
  { skip },
  async (t) => {
    // A multiplexer or terminal marker of the developer's own terminal would change the answer.
    const {
      TMUX: _tmux,
      TERM_PROGRAM: _program,
      SSH_CONNECTION: _ssh,
      REX_BLOCK: _block,
      REX_SERVER: _server,
      REX_SESSION: _session,
      CI: _ci,
      NO_COLOR: _noColor,
      ...env
    } = process.env;
    const terminal = nodePty.spawn(process.execPath, [CHILD], {
      cols: 40,
      rows: 10,
      cwd: fileURLToPath(new URL("..", import.meta.url)),
      env: { ...env, TERM: "xterm-256color" },
    });
    let output = "";
    let answered = false;
    let attributes = 0;
    let exited = false;
    terminal.onData((chunk) => {
      output += chunk;
      if (!answered && output.includes(QUERY)) {
        answered = true;
        terminal.write("\u001b]22:0\u001b\\");
      }
      // A terminal answers every one, also when it knows none of the questions before it. One left
      // unanswered keeps the graphics proof open: the first frames are then laid out for pixels,
      // with shorter controls, and the rows move under the pointer when the proof times out.
      const asked = output.split(ATTRIBUTES).length - 1;
      for (; attributes < asked; attributes += 1) terminal.write("\u001b[?62;22c");
    });
    terminal.onExit(() => {
      exited = true;
    });
    t.after(() => {
      if (!exited) terminal.kill("SIGKILL");
    });

    const shapes = () =>
      output
        .split("\u001b]22;")
        .slice(1)
        .map((rest) => rest.slice(0, rest.indexOf("\u001b\\")))
        .filter((name) => !name.startsWith("?"));
    const wait = (condition, message) =>
      until(t.signal, condition, () => `${message}: ${JSON.stringify(shapes())}`);
    const move = (line) => terminal.write(`\u001b[<35;2;${line}M`);
    const moveTo = async (line, name) => {
      const before = shapes().length;
      move(line);
      await wait(() => shapes().length > before, `no shape on row ${line}`);
      assert.equal(shapes().at(-1), name, `row ${line}`);
    };

    await wait(
      () => answered && output.includes("plain") && output.includes("\u001b[?1003h"),
      "the app never started",
    );
    await moveTo(1, "pointer");
    move(1);
    await moveTo(2, "text");
    await moveTo(4, "not-allowed");
    await moveTo(6, "wait");
    await moveTo(7, "");
    await moveTo(1, "pointer");
    // The content under a still pointer changes.
    const before = shapes().length;
    terminal.write("s");
    await wait(() => shapes().length > before, "no shape after the content changed");
    // Ctrl+C: a plain key would be typed into the field that now holds focus.
    terminal.write("\u0003");
    await wait(() => exited, "the app never quit");

    assert.deepEqual(shapes(), [
      "pointer",
      "text",
      "not-allowed",
      "wait",
      "",
      "pointer",
      "help",
      "",
    ]);
  },
);
