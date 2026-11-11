import { spawnSync } from "node:child_process";
import { join } from "node:path";
import process from "node:process";
import { fileURLToPath } from "node:url";

// Standard-library-only drag PTY Python owner facts. Importing this module must
// not allocate Node-PTY, fallback, or ambient terminal probes.
export const EXAMPLE_ROOT = fileURLToPath(new URL("..", import.meta.url));
export const DRAG_PTY_SCRIPT = join(EXAMPLE_ROOT, "test", "drag-pty-smoke.py");
export const DRAG_PYTHON = process.env.PYTHON ?? "python3";
export const POSIX_PLATFORMS = new Set(["aix", "darwin", "freebsd", "linux", "openbsd", "sunos"]);
export const DRAG_PYTHON_CAPABILITY_CHECK = POSIX_PLATFORMS.has(process.platform)
  ? spawnSync(DRAG_PYTHON, [DRAG_PTY_SCRIPT, "--check-cleanup-support"], { encoding: "utf8" })
  : null;
export const cleanupCapabilityGuardSkipReason = !POSIX_PLATFORMS.has(process.platform)
  ? "skipped: cleanup capability guard requires POSIX"
  : DRAG_PYTHON_CAPABILITY_CHECK === null ||
      DRAG_PYTHON_CAPABILITY_CHECK.error !== undefined ||
      DRAG_PYTHON_CAPABILITY_CHECK.status === null
    ? `skipped: ${DRAG_PYTHON} could not run the cleanup capability probe`
    : undefined;
export const cleanupPtySkipReason = !POSIX_PLATFORMS.has(process.platform)
  ? "skipped: owned PTY cleanup requires POSIX"
  : DRAG_PYTHON_CAPABILITY_CHECK === null ||
      DRAG_PYTHON_CAPABILITY_CHECK.error !== undefined ||
      DRAG_PYTHON_CAPABILITY_CHECK.status === null
    ? `skipped: ${DRAG_PYTHON} could not run the cleanup capability probe`
    : DRAG_PYTHON_CAPABILITY_CHECK.status !== 0
      ? `skipped: ${DRAG_PYTHON_CAPABILITY_CHECK.stderr.trim() || "Python cleanup capabilities are unavailable; set PYTHON to a compatible interpreter"}`
      : undefined;
