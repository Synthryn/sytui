#!/usr/bin/env node

import { spawnSync } from "node:child_process";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

// Keep these overrides out of authenticated native artifact builds.
export function rustDevEnvironment(environment = process.env) {
  if (environment.SYTUI_CI_RUST_DEV_LIMITS !== "1") return environment;
  return {
    ...environment,
    CARGO_BUILD_JOBS: "1",
    CARGO_INCREMENTAL: "0",
    CARGO_PROFILE_DEV_DEBUG: "0",
    CARGO_PROFILE_DEV_STRIP: "symbols",
    CARGO_PROFILE_DEV_CODEGEN_UNITS: "16",
    CARGO_PROFILE_TEST_DEBUG: "0",
    CARGO_PROFILE_TEST_STRIP: "symbols",
    CARGO_PROFILE_TEST_CODEGEN_UNITS: "16",
  };
}

export function runDevCargo(args, { environment = process.env, spawn = spawnSync } = {}) {
  const result = spawn(process.platform === "win32" ? "cargo.exe" : "cargo", args, {
    env: rustDevEnvironment(environment),
    shell: false,
    stdio: "inherit",
    windowsHide: true,
  });
  if (result.error !== undefined) throw result.error;
  return result.status ?? 1;
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = runDevCargo(process.argv.slice(2));
}
