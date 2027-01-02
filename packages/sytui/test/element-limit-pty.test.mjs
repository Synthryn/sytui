import assert from "node:assert/strict";
import process from "node:process";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { createVirtualScreen } from "../src/testing-virtual-screen.ts";
import { ptySupport } from "./pty/node-pty-test-helper.mjs";
import { supportsCanonicalNodeVersion } from "../../../scripts/release/release-package-contract.mjs";
import { until } from "./support/until.mjs";

const CHILD = fileURLToPath(new URL("./element-limit-pty-child.mjs", import.meta.url));
const LEAVE_ALT = "\u001b[?1049l";
const F2 = "\u001bOQ";
const F3 = "\u001bOR";
const size = { cols: 100, rows: 24 };

const { nodePty, skip } = await ptySupport(supportsCanonicalNodeVersion(process.versions.node));

/** `many` of `content` on F2, a few on F3; the input above it takes keys all the while. */
for (const [content, many, shown] of [
  ["list", 60_000, "row 59999"],
  ["list", 70_000, "exceeds 64512 elements"],
  ["markdown", 14_000, "This text is too long to show whole. Lines shown: "],
  ["messages", 900, "Message 899 line 19 is bold."],
]) {
  test(`${many} of a ${content} leave the app beside them alive`, { skip }, async (t) => {
    assert.ok(nodePty, "node-pty is required");
    const command = [
      "stty sane",
      "before=$(stty -g)",
      '"$SYTUI_TEST_RUN_NODE" "$SYTUI_TEST_RUN_CHILD"',
      "echo SYTUI_STATUS:$?:",
      'if [ "$before" = "$(stty -g)" ]; then echo SYTUI_TERMIOS:yes; else echo SYTUI_TERMIOS:no; fi',
    ].join("; ");
    const terminal = nodePty.spawn("sh", ["-c", command], {
      ...size,
      cwd: fileURLToPath(new URL("../../..", import.meta.url)),
      env: {
        ...process.env,
        TERM: "xterm-256color",
        SYTUI_TEST_RUN_NODE: process.execPath,
        SYTUI_TEST_RUN_CHILD: CHILD,
        SYTUI_TEST_CONTENT: content,
        SYTUI_TEST_MANY: String(many),
      },
      name: "xterm-256color",
    });
    const screen = createVirtualScreen(size.cols, size.rows);
    let output = "";
    terminal.onData((chunk) => {
      output += chunk;
      screen.apply(Buffer.from(chunk));
    });
    t.after(() => terminal.kill("SIGKILL"));
    const painted = () => screen.snapshot().rows.join("\n");
    const shows = (...texts) =>
      until(
        t.signal,
        () => {
          assert.doesNotMatch(output, /SYTUI_STATUS/u, `the app ended: ${output.slice(-2_000)}`);
          return texts.every((text) => painted().includes(text));
        },
        () => `not shown: ${texts.join(", ")} in ${painted()}\n${output.slice(-800)}`,
      );
    const last = {
      list: "row 4",
      markdown: "Line 4 is bold.",
      messages: "Message 4 line 19 is bold.",
    }[content];

    await shows("typed  beside 5", last);
    terminal.write(F2);
    await shows(`beside ${many}`, shown);
    terminal.write("x");
    await shows(`typed x beside ${many}`, shown);
    terminal.write(F3);
    await shows("typed x beside 5", last);
    terminal.write("y");
    await shows("typed xy beside 5");
    terminal.write("\u0003");
    await until(
      t.signal,
      () => /SYTUI_TERMIOS:\w+/u.test(output),
      () => `the app never exited: ${output.slice(-400)}`,
    );
    assert.match(output, /SYTUI_TERMIOS:yes/u);
    assert.doesNotMatch(output, /SYTUI_STATUS:1:/u);
    assert.ok(output.includes(LEAVE_ALT), "the alternate screen was not left");
  });
}
