import assert from "node:assert/strict";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { ptySupport } from "./pty/node-pty-test-helper.mjs";
import { supportsCanonicalNodeVersion } from "../../../scripts/release/release-package-contract.mjs";
import { assertConfirmDialogPty } from "./confirm-dialog-pty-probe.mjs";

const { nodePty, skip } = await ptySupport(supportsCanonicalNodeVersion(process.versions.node));
const testOptions = {
  timeout: 60_000,
  skip,
};
test(
  "raw Escape cancels root ConfirmDialog, then Quit restores the terminal",
  testOptions,
  async (t) => {
    assert.ok(nodePty, "node-pty is required");
    await assertConfirmDialogPty(
      nodePty,
      fileURLToPath(new URL("./confirm-dialog-pty-child.mjs", import.meta.url)),
      process.execPath,
      t.signal,
    );
  },
);
