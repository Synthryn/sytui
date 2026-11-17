import assert from "node:assert/strict";
import process from "node:process";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { ptySupport } from "./pty/node-pty-test-helper.mjs";
import { supportsCanonicalNodeVersion } from "../../../scripts/release/release-package-contract.mjs";

const TIMEOUT_MS = 20_000;
const CHILD = fileURLToPath(
  new URL("./run-exit-pty-child.mjs", import.meta.url),
);
// Alternate screen and mouse reporting that a native run enables and must restore.
const ENTER_ALT = "\u001b[?1049h";
const LEAVE_ALT = "\u001b[?1049l";

const { nodePty, skip } = await ptySupport(
  supportsCanonicalNodeVersion(process.versions.node),
);

const testOptions = Object.freeze({
  timeout: TIMEOUT_MS + 5_000,
  skip,
});

async function until(condition, message) {
  const deadline = Date.now() + TIMEOUT_MS;
  while (!condition() && Date.now() <= deadline) {
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  assert.ok(condition(), message());
}

test(
  "run() renders a tiny app and useApp().exit() ends it with the terminal restored",
  testOptions,
  async (t) => {
    assert.ok(nodePty, "node-pty is required");
    const command = [
      "stty sane",
      "snapshot() { stty -a | sed -e 's/-pendin//' -e 's/pendin//'; }",
      "before=$(snapshot)",
      '"$SYTUI_TEST_RUN_NODE" "$SYTUI_TEST_RUN_CHILD"',
      "status=$?",
      "after=$(snapshot)",
      "if [ \"$before\" = \"$after\" ]; then printf 'SYTUI_PTY_TERMIOS_RESTORED:yes\\n'; else printf 'SYTUI_PTY_TERMIOS_RESTORED:no\\n'; fi",
      'exit "$status"',
    ].join("; ");
    const {
      NO_COLOR: _noColor,
      TMUX: _tmux,
      SSH_CONNECTION: _ssh,
      ...inherited
    } = process.env;
    const terminal = nodePty.spawn("sh", ["-c", command], {
      cols: 60,
      rows: 10,
      cwd: fileURLToPath(new URL("../../..", import.meta.url)),
      env: {
        ...inherited,
        TERM: "xterm-256color",
        SYTUI_TEST_RUN_NODE: process.execPath,
        SYTUI_TEST_RUN_CHILD: CHILD,
      },
      name: "xterm-256color",
    });
    let output = "";
    terminal.onData((chunk) => {
      output += chunk;
    });
    t.after(() => terminal.kill("SIGKILL"));
    await until(
      () => output.includes("SYTUI_PTY_TERMIOS_RESTORED:"),
      () => `the app never exited: ${JSON.stringify(output.slice(-400))}`,
    );
    const summary = JSON.stringify(output.slice(-400));
    assert.ok(
      output.includes("run-exit-ready"),
      `the app never rendered: ${summary}`,
    );
    assert.ok(
      output.includes("SYTUI_TEST_RUN_EXIT:closed"),
      `run did not settle closed: ${summary}`,
    );
    assert.ok(
      output.includes("SYTUI_PTY_TERMIOS_RESTORED:yes"),
      `termios not restored: ${summary}`,
    );
    assert.equal(
      output.split(ENTER_ALT).length,
      output.split(LEAVE_ALT).length,
      "alternate screen pairs",
    );
    assert.ok(
      output.indexOf("run-exit-ready") < output.lastIndexOf(LEAVE_ALT),
      summary,
    );
  },
);

test(
  "run() renders a 5,000-row list as one complete commit",
  testOptions,
  async (t) => {
    assert.ok(nodePty, "node-pty is required");
    const terminal = nodePty.spawn(process.execPath, [CHILD], {
      cols: 60,
      rows: 10,
      cwd: fileURLToPath(new URL("../../..", import.meta.url)),
      env: {
        ...process.env,
        TERM: "xterm-256color",
        SYTUI_TEST_RUN_ROWS: "5000",
      },
      name: "xterm-256color",
    });
    let output = "";
    let exitCode;
    terminal.onData((chunk) => {
      output += chunk;
    });
    terminal.onExit((event) => {
      exitCode = event.exitCode;
    });
    t.after(() => terminal.kill("SIGKILL"));
    await until(
      () => exitCode !== undefined,
      () => `large list did not exit: ${JSON.stringify(output.slice(-400))}`,
    );
    assert.equal(exitCode, 0, output);
    assert.ok(output.includes("large-list-ready"), output);
    assert.ok(output.includes("SYTUI_TEST_RUN_EXIT:closed"), output);
    assert.ok(
      output.indexOf("large-list-ready") < output.lastIndexOf(LEAVE_ALT),
      output,
    );
    t.diagnostic(
      `5,000 rows PTY output: ${JSON.stringify(output.slice(-400))}`,
    );
  },
);
