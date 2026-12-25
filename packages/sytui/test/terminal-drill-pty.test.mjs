/** The terminal comes back after an app at tiny sizes is ended abnormally. */
import assert from "node:assert/strict";
import process from "node:process";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { ptySupport } from "./pty/node-pty-test-helper.mjs";
import { supportsCanonicalNodeVersion } from "../../../scripts/release/release-package-contract.mjs";
import { until } from "./support/until.mjs";

const CHILD = fileURLToPath(new URL("./terminal-drill-pty-child.mjs", import.meta.url));
const LEAVE_ALT = "\u001b[?1049l";
const MARK = "\u001b]9;sytui-drill:";

const { nodePty, skip } = await ptySupport(supportsCanonicalNodeVersion(process.versions.node));

/** The app under a shell that reports how it ended. */
function start(t) {
  assert.ok(nodePty, "node-pty is required");
  const command = [
    "stty sane",
    "before=$(stty -g)",
    '"$SYTUI_TEST_RUN_NODE" "$SYTUI_TEST_RUN_CHILD"',
    "echo SYTUI_STATUS:$?:",
    'if [ "$before" = "$(stty -g)" ]; then echo SYTUI_TERMIOS:yes; else echo SYTUI_TERMIOS:no; fi',
  ].join("; ");
  // A multiplexer or SSH marker would turn the graphics probes off.
  const env = Object.fromEntries(
    Object.entries(process.env).filter(
      ([name]) => !/^(?:NO_COLOR|TMUX|ZELLIJ|STY|REX_|SSH_|SYTUI_RENDERER)/u.test(name),
    ),
  );
  const terminal = nodePty.spawn("sh", ["-c", command], {
    cols: 60,
    rows: 20,
    name: "xterm-kitty",
    cwd: fileURLToPath(new URL("..", import.meta.url)),
    env: {
      ...env,
      TERM: "xterm-kitty",
      SYTUI_TEST_RUN_NODE: process.execPath,
      SYTUI_TEST_RUN_CHILD: CHILD,
    },
  });
  let output = "";
  terminal.onData((chunk) => {
    output += chunk;
  });
  t.after(() => terminal.kill("SIGKILL"));
  const waitFor = (pattern) =>
    until(
      t.signal,
      () => pattern.exec(output),
      () => `no ${pattern}: ${JSON.stringify(output.slice(-600))}`,
    );
  return {
    terminal,
    waitFor,
    mark: (name) => waitFor(new RegExp(`${MARK.replace("]", "\\]")}${name}`, "u")),
    output: () => output,
  };
}

test("tiny sizes and then a kill leave the terminal restored", { skip }, async (t) => {
  const run = start(t);
  const [, pid] = await run.waitFor(/sytui-drill:ready:(\d+)/u);
  for (const [columns, rows] of [
    [20, 14],
    [20, 6],
    [8, 3],
  ]) {
    run.terminal.resize(columns, rows);
    await run.mark(`${columns}x${rows}`);
  }
  const killedAt = run.output().length;
  process.kill(Number(pid), "SIGABRT");
  await run.waitFor(/SYTUI_TERMIOS:\w+/u);
  const output = run.output();
  assert.ok(output.includes("SYTUI_TERMIOS:yes"), "termios not restored");
  assert.ok(output.indexOf(LEAVE_ALT, killedAt) !== -1, "the alternate screen was not left");
  assert.ok(!output.includes("SYTUI_STATUS:0:"), "the kill did not end the app");
});
