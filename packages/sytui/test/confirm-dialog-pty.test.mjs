import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { loadNodePty } from "../../../examples/sytui-pty-smoke/test/node-pty-test-helper.mjs";
import { supportsCanonicalNodeVersion } from "../../../scripts/release-package-contract.mjs";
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
