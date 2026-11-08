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

// A Rust test binary that produces no exit within this bound fails the gate by name
// instead of holding the whole CI job. The binaries are built before the bound starts.
const TEST_BINARY_TIMEOUT_MS = 15 * 60 * 1_000;

const DEFERRED_PACKAGES = new Set(["sytui-cabi", "sytui-pyo3"]);
const ALPHA_EXCLUDES = ["--exclude", "sytui-cabi", "--exclude", "sytui-pyo3"];
const CHECKS = Object.freeze([
  Object.freeze({ args: ["fmt", "--all", "--", "--check"] }),
  Object.freeze({
    args: [
      "check",
      "--workspace",
      ...ALPHA_EXCLUDES,
      "--all-targets",
      "--all-features",
      "--locked",
    ],
    rustflags: "-D warnings",
  }),
  Object.freeze({
    args: [
      "clippy",
      "--workspace",
      ...ALPHA_EXCLUDES,
      "--all-targets",
      "--all-features",
      "--locked",
      "--",
      "-D",
      "clippy::all",
    ],
  }),
  Object.freeze({
    args: ["test", "--workspace", ...ALPHA_EXCLUDES, "--all-features", "--locked", "--no-run"],
  }),
  Object.freeze({ bounded: true }),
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
  const run = (args, env, options = {}) =>
    spawn(cargo, args, {
      cwd: root,
      env,
      shell: false,
      stdio: "inherit",
      windowsHide: true,
      ...options,
    });
  for (const check of CHECKS) {
    if (check.bounded === true) {
      const status = runBoundedTests(run, cargoEnvironment);
      if (status !== 0) return status;
      continue;
    }
    const result = run(
      check.args,
      check.rustflags === undefined
        ? cargoEnvironment
        : { ...cargoEnvironment, RUSTFLAGS: check.rustflags },
    );
    if (result.error !== undefined) throw result.error;
    if (result.status !== 0) return result.status ?? 1;
  }
  return 0;
}

/** Cargo selectors for every test binary of the workspace, one entry per binary. */
export function workspaceTestBinaries(metadata) {
  const binaries = [];
  for (const { name: pkg, targets } of metadata.packages) {
    if (DEFERRED_PACKAGES.has(pkg)) continue;
    for (const target of targets) {
      const [kind] = target.kind;
      if (target.test === false && target.doctest === false) continue;
      if (kind === "test" || kind === "bin") {
        if (target.test !== false) {
          binaries.push({ pkg, label: target.name, select: [`--${kind}`, target.name] });
        }
      } else if (kind !== "example" && kind !== "bench" && kind !== "custom-build") {
        if (target.test !== false) binaries.push({ pkg, label: "lib", select: ["--lib"] });
        if (target.doctest !== false) binaries.push({ pkg, label: "doc-tests", select: ["--doc"] });
      }
    }
  }
  return binaries;
}

function runBoundedTests(run, environment) {
  const metadata = run(
    ["metadata", "--no-deps", "--format-version", "1", "--locked"],
    environment,
    {
      stdio: ["inherit", "pipe", "inherit"],
      encoding: "utf8",
    },
  );
  if (metadata.error !== undefined) throw metadata.error;
  if (metadata.status !== 0) return metadata.status ?? 1;
  for (const { pkg, label, select } of workspaceTestBinaries(JSON.parse(metadata.stdout))) {
    const result = run(
      [
        "test",
        "--package",
        pkg,
        "--all-features",
        "--locked",
        ...select,
        ...(pkg === "sytui-terminal" ? ["--", "--skip", "child_pty::"] : []),
      ],
      environment,
      { timeout: TEST_BINARY_TIMEOUT_MS, killSignal: "SIGKILL" },
    );
    if (result.error?.code === "ETIMEDOUT") {
      console.error(
        `check-rust: test binary ${pkg}:${label} stalled for ${String(TEST_BINARY_TIMEOUT_MS / 1_000)} s and was killed`,
      );
      return 124;
    }
    if (result.error !== undefined) throw result.error;
    if (result.status !== 0) return result.status ?? 1;
  }
  return 0;
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = runRustChecks();
}
