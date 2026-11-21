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
// `static` checks read the sources; `tests` build and run them (the `build` and `run` scopes are its
// two halves, which the parallel gate schedules as separate steps). The tiers run them separately.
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
    also: "build",
    args: ["test", "--workspace", "--all-features", "--locked", "--no-run"],
  }),
  Object.freeze({ scope: "tests", also: "run", bounded: true }),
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
  shard = { index: 0, count: 1 },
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
    if (scope !== "all" && check.scope !== scope && check.also !== scope) continue;
    if (check.bounded === true) {
      const status = runBoundedTests(run, cargoEnvironment, shard);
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

// Packages whose tests start the package's own executable.
const SELF_EXECUTING = new Set(["sytui-native-test"]);

/** `--shard=2/3` selects every third test binary, starting at the second: sharded steps split the run. */
export function parseShard(flag) {
  const match = /^(\d+)\/(\d+)$/u.exec(flag);
  if (match === null || Number(match[1]) < 1 || Number(match[1]) > Number(match[2])) {
    throw new Error(`unknown shard: ${flag} (want K/N with 1 <= K <= N)`);
  }
  return { index: Number(match[1]) - 1, count: Number(match[2]) };
}

function runBoundedTests(run, environment, shard) {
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
  const binaries = workspaceTestBinaries(JSON.parse(metadata.stdout));
  const selections = new Map(binaries.map(({ select }) => [select.join(" "), select]));
  // Every cargo run re-links the package's own executables, and those packages' tests start
  // theirs and check its identity: all of one such package's tests share a shard.
  const pinned = new Set(
    binaries.filter(({ pkg }) => SELF_EXECUTING.has(pkg)).map(({ select }) => select.join(" ")),
  );
  let spread = 0;
  for (const [label, select] of selections) {
    if ((pinned.has(label) ? 0 : spread++) % shard.count !== shard.index) continue;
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
  const flags = process.argv.slice(2);
  const shardFlag = flags.find((flag) => flag.startsWith("--shard="));
  const [scope = "all"] = flags
    .filter((flag) => flag !== shardFlag)
    .map((flag) => flag.replace(/^--/u, ""));
  if (!["all", "static", "tests", "build", "run"].includes(scope))
    throw new Error(`unknown scope: ${scope}`);
  process.exitCode = runRustChecks({
    scope,
    shard: shardFlag === undefined ? undefined : parseShard(shardFlag.slice("--shard=".length)),
  });
}
