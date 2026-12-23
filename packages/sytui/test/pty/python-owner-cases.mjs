import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import {
  DRAG_PTY_SCRIPT,
  DRAG_PYTHON,
  DRAG_PYTHON_CAPABILITY_CHECK,
  PTY_ROOT,
  cleanupCapabilityGuardSkipReason,
  cleanupPtySkipReason,
} from "./python-owner.mjs";

export function registerPythonOwnerTests() {
  void test(
    "drag PTY Python preflight reports unsupported cleanup capabilities with a remedy",
    { skip: cleanupCapabilityGuardSkipReason, timeout: 60_000 },
    () => {
      const check = DRAG_PYTHON_CAPABILITY_CHECK;
      assert.notEqual(check, null);
      if (check === null) {
        throw new Error("cleanup capability probe was unavailable");
      }
      assert.equal(check.error, undefined, check.error?.message);
      assert.notEqual(check.status, null);
      if (check.status === 0) {
        assert.match(check.stdout, /drag PTY cleanup capabilities: PASS/u);
      } else {
        assert.equal(check.status, 2, check.stderr);
        assert.match(check.stderr, /requires .*set PYTHON to a compatible interpreter/u);
      }
    },
  );

  void test(
    "drag PTY entry paths reject missing waitid before creating processes or descriptors",
    { skip: cleanupCapabilityGuardSkipReason, timeout: 60_000 },
    () => {
      const result = spawnSync(DRAG_PYTHON, [DRAG_PTY_SCRIPT, "--test-capability-guard"], {
        cwd: PTY_ROOT,
        encoding: "utf8",
        timeout: 60_000,
      });
      assert.equal(result.error, undefined, result.error?.message);
      assert.equal(result.status, 0, `${result.stdout}${result.stderr}`);
      assert.match(result.stdout, /cleanup capability guard: PASS/u);
    },
  );

  void test(
    "drag PTY cleanup escalates, reaps its owned process group, and closes its descriptor",
    { skip: cleanupPtySkipReason, timeout: 60_000 },
    () => {
      const result = spawnSync(DRAG_PYTHON, [DRAG_PTY_SCRIPT, "--test-cleanup"], {
        cwd: PTY_ROOT,
        encoding: "utf8",
        timeout: 60_000,
      });
      assert.equal(result.error, undefined, result.error?.message);
      assert.equal(result.status, 0, `${result.stdout}${result.stderr}`);
      assert.match(result.stdout, /owned PTY child cleanup: PASS/u);
    },
  );

  void test(
    "drag PTY owner cancellation reaches pinned cleanup and terminates through the signal",
    { skip: cleanupPtySkipReason, timeout: 60_000 },
    () => {
      const result = spawnSync(DRAG_PYTHON, [DRAG_PTY_SCRIPT, "--test-owner-cancellation"], {
        cwd: PTY_ROOT,
        encoding: "utf8",
        timeout: 60_000,
      });
      assert.equal(result.error, undefined, result.error?.message);
      assert.equal(result.status, 0, `${result.stdout}${result.stderr}`);
      assert.match(result.stdout, /owner cancellation cleanup: PASS/u);
    },
  );
}
