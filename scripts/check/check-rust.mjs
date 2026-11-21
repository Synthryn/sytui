#!/usr/bin/env node

import { spawnSync } from "node:child_process";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { rustDevEnvironment } from "../build/cargo-dev.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");

// Clippy can abort in rustc's incremental cleanup on macOS. Line tables keep panic locations while
// shrinking the dev and test builds and their link time.
const NO_INCREMENTAL = Object.freeze({
  CARGO_INCREMENTAL: "0",
  CARGO_PROFILE_DEV_DEBUG: "line-tables-only",
  CARGO_PROFILE_TEST_DEBUG: "line-tables-only",
});
// Cargo uses every core unless the caller opts into the constrained local limits (or CI sets its own).
const LOCAL_LIMITS = Object.freeze({ ...NO_INCREMENTAL, CARGO_BUILD_JOBS: "1" });

// A Rust test binary that produces no exit within this bound fails the gate by name
// instead of holding the whole CI job. The binaries are built before the bound starts.
const TEST_BINARY_TIMEOUT_MS = 15 * 60 * 1_000;

// Clippy with `-D warnings` is a superset of `cargo check`, so there is no separate check pass.
// `static` checks read the sources; `tests` build and run them. The tiers run them separately.
const CHECKS = Object.freeze([
  Object.freeze({ scope: "static", args: ["fmt", "--all", "--", "--check"] }),
  Object.freeze({
    scope: "static",
    args: [
      "clippy",
      "--workspace",
      "--all-targets",
      "--all-features",
      "--locked",
      "--",
      "-D",
      "warnings",
    ],
  }),
  Object.freeze({
    scope: "tests",
    args: ["test", "--workspace", "--all-features", "--locked", "--no-run"],
  }),
  Object.freeze({ scope: "tests", bounded: true }),
  Object.freeze({
    scope: "tests",
    args: ["metadata", "--no-deps", "--format-version", "1", "--locked"],
  }),
]);

export function runRustChecks({
  root = ROOT,
  platform = process.platform,
  environment = process.env,
  spawn = spawnSync,
  scope = "all",
} = {}) {
  const cargo = platform === "win32" ? "cargo.exe" : "cargo";
  const resourceEnvironment =
    environment.SYTUI_LOCAL_VALIDATION_LIMITS === "1"
      ? { ...LOCAL_LIMITS, RUST_TEST_THREADS: "1" }
      : NO_INCREMENTAL;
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
    if (scope !== "all" && check.scope !== scope) continue;
    if (check.bounded === true) {
      const status = runBoundedTests(run, cargoEnvironment);
      if (status !== 0) return status;
      continue;
    }
    const result = run(check.args, cargoEnvironment);
    if (result.error !== undefined) throw result.error;
    if (result.status !== 0) return result.status ?? 1;
  }
  return 0;
}

/** Cargo selectors for every test binary of the workspace, one entry per binary. */
export function workspaceTestBinaries(metadata) {
  const binaries = [];
  for (const { name: pkg, targets } of metadata.packages) {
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
  // Selecting with `--workspace` keeps the feature set of the `--no-run` build above. A
  // `--package` selection would resolve features again per package and rebuild every
  // dependency (and re-run the engine build script) once per package.
  const selections = new Map(
    workspaceTestBinaries(JSON.parse(metadata.stdout)).map(({ select }) => [
      select.join(" "),
      select,
    ]),
  );
  for (const [label, select] of selections) {
    const result = run(
      [
        "test",
        "--workspace",
        "--all-features",
        "--locked",
        ...select,
        // The terminal crate's child PTY tests need a real terminal; the PTY suites cover them.
        "--",
        "--skip",
        "child_pty::",
      ],
      environment,
      { timeout: TEST_BINARY_TIMEOUT_MS, killSignal: "SIGKILL" },
    );
    if (result.error?.code === "ETIMEDOUT") {
      console.error(
        `check-rust: test binary ${label} stalled for ${String(TEST_BINARY_TIMEOUT_MS / 1_000)} s and was killed`,
      );
      return 124;
    }
    if (result.error !== undefined) throw result.error;
    if (result.status !== 0) return result.status ?? 1;
  }
  return 0;
}

if (process.argv[1] !== undefined && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [scope = "all"] = process.argv.slice(2).map((flag) => flag.replace(/^--/u, ""));
  if (!["all", "static", "tests"].includes(scope)) throw new Error(`unknown scope: ${scope}`);
  process.exitCode = runRustChecks({ scope });
}
