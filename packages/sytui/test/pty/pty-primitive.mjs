import { spawnSync } from "node:child_process";
import process from "node:process";
import { supportsCanonicalNodeVersion } from "../../../../scripts/release/release-package-contract.mjs";
import { POSIX_PLATFORMS } from "./python-owner.mjs";

export function detectPtyPrimitive() {
  if (!POSIX_PLATFORMS.has(process.platform)) return null;
  if (expectPtyAvailable()) return "expect";
  if (scriptPtyAvailable()) return "script";
  return null;
}

export function expectPtyAvailable() {
  const result = spawnSync("expect", ["-v"], { encoding: "utf8" });
  return !result.error && result.status === 0;
}

export function scriptPtyAvailable() {
  if (!POSIX_PLATFORMS.has(process.platform)) return false;
  const probeArguments =
    process.platform === "linux" ? ["-q", "-c", "true", "/dev/null"] : ["-q", "/dev/null", "true"];
  const result = spawnSync("script", probeArguments, { encoding: "utf8" });
  return !result.error && result.status === 0;
}

export function unsupportedReason() {
  if (!POSIX_PLATFORMS.has(process.platform)) {
    return "skipped: real POSIX PTYs are unavailable on this platform";
  }
  return "skipped: neither node-pty, expect, nor script is installed for the POSIX PTY smoke";
}

export function runtimeSupported() {
  return (
    typeof process.versions.bun === "string" || supportsCanonicalNodeVersion(process.versions.node)
  );
}
