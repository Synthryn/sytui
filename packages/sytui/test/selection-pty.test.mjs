import assert from "node:assert/strict";
import process from "node:process";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { ptySupport } from "./pty/node-pty-test-helper.mjs";
import { supportsCanonicalNodeVersion } from "../../../scripts/release/release-package-contract.mjs";
import { until } from "./support/until.mjs";

const CHILD = fileURLToPath(new URL("./selection-pty-child.mjs", import.meta.url));
const { nodePty, skip } = await ptySupport(supportsCanonicalNodeVersion(process.versions.node));
const testOptions = Object.freeze({
  skip,
});

async function waitFor(t, session, predicate, describe) {
  await until(
    t.signal,
    () => {
      assert.equal(session.exited, null, `the app exited: ${session.output.slice(-300)}`);
      return predicate();
    },
    describe,
  );
}

// The background the default theme gives selected text (`--color-selection`).
const SELECTION_BACKGROUND = "48;2;59;79;156";

test("a mouse text selection repaints through native-owned output", testOptions, async (t) => {
  assert.ok(nodePty, "node-pty is required");
  const env = {
    ...process.env,
    COLORTERM: "truecolor",
    TERM: "xterm-256color",
    SYTUI_RENDERER: "cell",
  };
  // A caller's NO_COLOR would remove the color this test looks for.
  delete env.NO_COLOR;
  const terminal = nodePty.spawn(process.execPath, [CHILD], {
    cols: 40,
    rows: 4,
    cwd: fileURLToPath(new URL("../../..", import.meta.url)),
    env,
    name: "xterm-256color",
  });
  const session = { output: "", exited: null };
  terminal.onData((chunk) => {
    session.output += chunk;
  });
  terminal.onExit((event) => {
    session.exited = event;
  });
  try {
    // The frame is painted cell by cell, then mouse reporting is enabled.
    await waitFor(
      t,
      session,
      () => session.output.includes("\u001b[?1006h"),
      () => `the first frame was not written: ${JSON.stringify(session.output.slice(-300))}`,
    );
    const before = session.output.length;
    // Press on "selectable", drag across "words", release.
    terminal.write("\u001b[<0;1;1M");
    terminal.write("\u001b[<32;16;1M");
    // The selected cells are repainted with the theme's selection color.
    await waitFor(
      t,
      session,
      () => session.output.slice(before).includes(SELECTION_BACKGROUND),
      () => `no selection repaint: ${JSON.stringify(session.output.slice(before, before + 400))}`,
    );
    terminal.write("\u001b[<0;16;1m");
  } finally {
    terminal.kill();
  }
});
