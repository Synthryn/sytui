import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { loadGuardedNodePty as loadNodePty } from "../../../examples/sytui-pty-smoke/test/node-pty-test-helper.mjs";
import { supportsCanonicalNodeVersion } from "../../../scripts/release/release-package-contract.mjs";
import { assertConfirmDialogPty } from "./confirm-dialog-pty-probe.mjs";

const supported =
  supportsCanonicalNodeVersion(process.versions.node) &&
  process.platform === "darwin" &&
  process.arch === "arm64";
const nodePty = supported ? await loadNodePty() : null;
const testOptions = {
  timeout: 15000,
  skip: supported ? false : "requires supported Node 22 darwin-arm64 PTY",
};
test(
  "raw Escape cancels root ConfirmDialog, then Quit restores the terminal",
  testOptions,
  async () => {
    assert.ok(nodePty, "node-pty is required");
    await assertConfirmDialogPty(
      nodePty,
      fileURLToPath(new URL("./confirm-dialog-pty-child.mjs", import.meta.url)),
    );
  },
);

function stalledDialogTerminal() {
  let onData;
  return {
    killed: false,
    onData(listener) {
      onData = listener;
      queueMicrotask(() => listener("ready\u001b]sytui-confirm:ready\u0007"));
    },
    onExit() {},
    write(input) {
      if (input === "o") {
        queueMicrotask(() => onData("\r\nApply change?\u001b]sytui-confirm:open\u0007"));
      }
    },
    kill() {
      this.killed = true;
    },
  };
}

test("bounds Escape cancellation independently of the overall PTY timeout", async (context) => {
  context.mock.timers.enable({ apis: ["setTimeout"] });
  const terminal = stalledDialogTerminal();
  let outcome;
  const result = assertConfirmDialogPty({ spawn: () => terminal }, "unused-test-child").then(
    () => (outcome = "resolved"),
    (error) => (outcome = error.message),
  );
  await new Promise(setImmediate);
  context.mock.timers.tick(1000);
  await new Promise(setImmediate);
  assert.equal(outcome, "Escape did not cancel the dialog within 1000ms");
  await result;
  assert.equal(terminal.killed, true);
});
