#!/usr/bin/env node

import { spawnSync } from "node:child_process";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { rustDevEnvironment } from "./cargo-dev.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

const RESOURCE_SAFE_ENVIRONMENT = Object.freeze({
  // Rust 1.85 clippy can abort in rustc's incremental cleanup on macOS.
  CARGO_BUILD_JOBS: "1",
  CARGO_INCREMENTAL: "0",
});

const CHECKS = Object.freeze([
  Object.freeze({ args: ["fmt", "--all", "--", "--check"] }),
  Object.freeze({
    args: ["check", "--workspace", "--all-targets", "--all-features", "--locked"],
    rustflags: "-D warnings",
  }),
  Object.freeze({
    args: [
      "clippy",
      "--workspace",
      "--all-targets",
      "--all-features",
      "--locked",
      "--",
      "-D",
      "clippy::all",
    ],
  }),
  Object.freeze({ args: ["test", "--workspace", "--all-features", "--locked"] }),
  Object.freeze({ args: ["metadata", "--no-deps", "--format-version", "1", "--locked"] }),
]);

export function runRustChecks({
  root = ROOT,
  platform = process.platform,
  environment = process.env,
  spawn = spawnSync,
} = {}) {
  const cargo = platform === "win32" ? "cargo.exe" : "cargo";
  const resourceEnvironment =
    environment.SYTUI_LOCAL_VALIDATION_LIMITS === "1"
      ? { ...RESOURCE_SAFE_ENVIRONMENT, RUST_TEST_THREADS: "1" }
      : RESOURCE_SAFE_ENVIRONMENT;
  const cargoEnvironment = rustDevEnvironment({ ...environment, ...resourceEnvironment });
  for (const check of CHECKS) {
    const result = spawn(cargo, check.args, {
      cwd: root,
      env:
        check.rustflags === undefined
          ? cargoEnvironment
          : {
              ...cargoEnvironment,
              RUSTFLAGS: check.rustflags,
            },
      shell: false,
      stdio: "inherit",
      windowsHide: true,
    });
    if (result.error !== undefined) throw result.error;
    if (result.status !== 0) return result.status ?? 1;
  }
  return 0;
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = runRustChecks();
}
