import assert from "node:assert/strict";
import { test } from "node:test";
import { parseShard, runRustChecks, workspaceTestBinaries } from "./check-rust.mjs";
import { runDevCargo, rustDevEnvironment } from "../build/cargo-dev.mjs";
import * as lineBreakTableTests from "../spec/generate-linebreak-tables.test.mjs";

void lineBreakTableTests;

const TEST_WORKSPACE = ["test", "--workspace", "--all-features", "--locked"];

const METADATA = {
  packages: [
    {
      name: "pkg-a",
      targets: [
        { kind: ["lib"], name: "pkg_a", test: true, doctest: true },
        { kind: ["test"], name: "contract", test: true, doctest: false },
      ],
    },
  ],
};

/** A fake cargo that succeeds and answers `metadata` with one small workspace. */
function fakeCargo(calls = []) {
  return (actualCommand, args, options) => {
    calls.push({ actualCommand, args, options });
    return { status: 0, stdout: args[0] === "metadata" ? JSON.stringify(METADATA) : "" };
  };
}

void test("runs the locked Rust gate without shell quoting on Windows and POSIX", () => {
  for (const [platform, command] of [
    ["win32", "cargo.exe"],
    ["linux", "cargo"],
  ]) {
    const environment = {
      PATH: "test-path",
      RUSTFLAGS: "inherited",
      CARGO_BUILD_JOBS: "99",
      CARGO_INCREMENTAL: "1",
    };
    const calls = [];
    const status = runRustChecks({
      root: "test-root",
      platform,
      environment,
      spawn: fakeCargo(calls),
    });

    assert.equal(status, 0);
    assert.deepEqual(
      calls.map(({ actualCommand, args }) => [actualCommand, args]),
      [
        [command, ["fmt", "--all", "--", "--check"]],
        [
          command,
          [
            "clippy",
            "--workspace",
            "--all-targets",
            "--all-features",
            "--locked",
            "--",
            "-D",
            "warnings",
          ],
        ],
        [command, ["clippy", "-p", "sytui-napi", "--locked", "--", "-D", "warnings"]],
        [command, ["test", "--workspace", "--all-features", "--locked", "--no-run"]],
        [command, ["metadata", "--no-deps", "--format-version", "1", "--locked"]],
        [command, [...TEST_WORKSPACE, "--lib"]],
        [command, [...TEST_WORKSPACE, "--doc"]],
        [command, [...TEST_WORKSPACE, "--test", "contract"]],
        [command, ["metadata", "--no-deps", "--format-version", "1", "--locked"]],
      ],
    );
    assert.equal(calls[0].options.env.PATH, environment.PATH);
    assert.equal(calls[0].options.env.CARGO_BUILD_JOBS, "99");
    assert.equal(calls[0].options.env.CARGO_INCREMENTAL, "0");
    assert.equal(environment.CARGO_BUILD_JOBS, "99");
    assert.equal(environment.CARGO_INCREMENTAL, "1");
    assert.equal(
      calls.every(({ options }) => options.shell === false),
      true,
    );
    assert.equal(
      calls.every(({ options }) => options.windowsHide === true),
      true,
    );
  }
});

void test("local Rust test threads: literal opt-in caps every command", () => {
  for (const [platform, command] of [
    ["win32", "cargo.exe"],
    ["linux", "cargo"],
  ]) {
    const environment = Object.freeze({
      PATH: "test-path",
      RUST_TEST_THREADS: "8",
      SYTUI_LOCAL_VALIDATION_LIMITS: "1",
      CARGO_BUILD_JOBS: "99",
      CARGO_INCREMENTAL: "1",
    });
    const calls = [];
    const status = runRustChecks({
      root: "test-root",
      platform,
      environment,
      spawn: fakeCargo(calls),
    });

    assert.equal(status, 0);
    assert.equal(calls.length, 9);
    assert.equal(
      calls.every(
        ({ actualCommand, options }) =>
          actualCommand === command &&
          options.env.RUST_TEST_THREADS === "1" &&
          options.env.CARGO_BUILD_JOBS === "1" &&
          options.env.CARGO_INCREMENTAL === "0",
      ),
      true,
    );
    assert.deepEqual(environment, {
      PATH: "test-path",
      RUST_TEST_THREADS: "8",
      SYTUI_LOCAL_VALIDATION_LIMITS: "1",
      CARGO_BUILD_JOBS: "99",
      CARGO_INCREMENTAL: "1",
    });
  }
});

void test("local Rust test threads: non-literal opt-in preserves inherited threads", () => {
  for (const validationLimits of [undefined, "0", "true"]) {
    const environment = Object.freeze({
      PATH: "test-path",
      RUST_TEST_THREADS: "8",
      SYTUI_LOCAL_VALIDATION_LIMITS: validationLimits,
      CARGO_BUILD_JOBS: "99",
      CARGO_INCREMENTAL: "1",
    });
    const calls = [];
    const status = runRustChecks({
      root: "test-root",
      platform: "linux",
      environment,
      spawn: fakeCargo(calls),
    });

    assert.equal(status, 0);
    assert.equal(calls.length, 9);
    assert.equal(
      calls.every(
        ({ actualCommand, options }) =>
          actualCommand === "cargo" &&
          options.env.RUST_TEST_THREADS === "8" &&
          options.env.CARGO_BUILD_JOBS === "99" &&
          options.env.CARGO_INCREMENTAL === "0",
      ),
      true,
    );
    assert.deepEqual(environment, {
      PATH: "test-path",
      RUST_TEST_THREADS: "8",
      SYTUI_LOCAL_VALIDATION_LIMITS: validationLimits,
      CARGO_BUILD_JOBS: "99",
      CARGO_INCREMENTAL: "1",
    });
  }
});

void test("local Rust test threads: absent threads remain absent by default", () => {
  for (const [platform, command] of [
    ["win32", "cargo.exe"],
    ["linux", "cargo"],
  ]) {
    const environment = Object.freeze({
      PATH: "test-path",
      CARGO_BUILD_JOBS: "99",
      CARGO_INCREMENTAL: "1",
    });
    const calls = [];
    const status = runRustChecks({
      root: "test-root",
      platform,
      environment,
      spawn: fakeCargo(calls),
    });

    assert.equal(status, 0);
    assert.equal(calls.length, 9);
    assert.equal(
      calls.every(
        ({ actualCommand, options }) =>
          actualCommand === command &&
          !Object.hasOwn(options.env, "RUST_TEST_THREADS") &&
          options.env.CARGO_BUILD_JOBS === "99" &&
          options.env.CARGO_INCREMENTAL === "0",
      ),
      true,
    );
    assert.deepEqual(environment, {
      PATH: "test-path",
      CARGO_BUILD_JOBS: "99",
      CARGO_INCREMENTAL: "1",
    });
  }
});

const verbs = (scope) => {
  const calls = [];
  assert.equal(runRustChecks({ scope, spawn: fakeCargo(calls) }), 0);
  return calls.map(({ args }) => args[0]);
};

void test("scope selects the static checks or the test checks", () => {
  assert.deepEqual(verbs("static"), ["fmt", "clippy", "clippy"]);
  assert.deepEqual(verbs("tests").slice(0, 2), ["test", "metadata"]);
  assert.ok(!verbs("tests").includes("clippy"));
  assert.deepEqual(verbs("build"), ["test"]);
  assert.deepEqual(verbs("run").slice(0, 2), ["metadata", "test"]);
});

const selected = (shard) => {
  const calls = [];
  assert.equal(runRustChecks({ scope: "run", shard, spawn: fakeCargo(calls) }), 0);
  return calls.slice(1).map(({ args }) => args.slice(4).join(" "));
};
void test("a shard runs every Nth test binary and together the shards run them all", () => {
  assert.deepEqual(selected(parseShard("1/2")), ["--lib", "--test contract"]);
  assert.deepEqual(selected(parseShard("2/2")), ["--doc"]);
  assert.throws(() => parseShard("3/2"), /unknown shard/u);
});

void test("stops at the first failed Rust command and preserves its status", () => {
  let calls = 0;
  assert.equal(
    runRustChecks({
      spawn: () => {
        calls += 1;
        return { status: 17 };
      },
    }),
    17,
  );
  assert.equal(calls, 1);
});

void test("CI development limits override resource settings without changing flags or release profiles", () => {
  const environment = Object.freeze({
    SYTUI_CI_RUST_DEV_LIMITS: "1",
    CARGO_BUILD_JOBS: "99",
    CARGO_INCREMENTAL: "1",
    CARGO_PROFILE_DEV_DEBUG: "2",
    CARGO_PROFILE_TEST_CODEGEN_UNITS: "256",
    CARGO_PROFILE_RELEASE_DEBUG: "1",
    RUSTFLAGS: "-Zsanitizer=address",
    CARGO_ENCODED_RUSTFLAGS: "-D\u001fwarnings",
  });
  const limited = rustDevEnvironment(environment);
  assert.deepEqual(limited, {
    ...environment,
    CARGO_BUILD_JOBS: "1",
    CARGO_INCREMENTAL: "0",
    CARGO_PROFILE_DEV_DEBUG: "0",
    CARGO_PROFILE_DEV_STRIP: "symbols",
    CARGO_PROFILE_DEV_CODEGEN_UNITS: "16",
    CARGO_PROFILE_TEST_DEBUG: "0",
    CARGO_PROFILE_TEST_STRIP: "symbols",
    CARGO_PROFILE_TEST_CODEGEN_UNITS: "16",
  });
  assert.equal(environment.CARGO_BUILD_JOBS, "99");
  const calls = [];
  assert.equal(
    runRustChecks({
      environment,
      spawn: fakeCargo(calls),
    }),
    0,
  );
  assert.equal(calls.length, 9);
  for (const { options } of calls) {
    assert.equal(options.env.CARGO_PROFILE_DEV_DEBUG, "0");
    assert.equal(options.env.CARGO_PROFILE_TEST_DEBUG, "0");
    assert.equal(options.env.CARGO_PROFILE_DEV_CODEGEN_UNITS, "16");
    assert.equal(options.env.CARGO_PROFILE_TEST_CODEGEN_UNITS, "16");
  }
});

void test("development defaults require literal CI opt-in", () => {
  for (const value of [undefined, "", "0", "true", " 1", "2"]) {
    const environment = Object.freeze({
      SYTUI_CI_RUST_DEV_LIMITS: value,
      CARGO_BUILD_JOBS: "7",
      CARGO_INCREMENTAL: "1",
      CARGO_PROFILE_DEV_DEBUG: "2",
    });
    assert.equal(rustDevEnvironment(environment), environment);
  }
});

void test("development Cargo preserves sanitizer arguments and propagates failures", () => {
  const environment = Object.freeze({
    SYTUI_CI_RUST_DEV_LIMITS: "1",
    RUSTFLAGS: "-Zsanitizer=address",
  });
  const args = ["+nightly-2026-09-21", "test", "--locked", "-Zbuild-std"];
  const calls = [];
  assert.equal(
    runDevCargo(args, {
      environment,
      spawn: (command, actualArgs, options) => {
        calls.push({ command, args: actualArgs, options });
        return { status: 17 };
      },
    }),
    17,
  );
  assert.equal(calls.length, 1);
  assert.equal(calls[0].command, process.platform === "win32" ? "cargo.exe" : "cargo");
  assert.deepEqual(calls[0].args, args);
  assert.equal(calls[0].options.env.RUSTFLAGS, "-Zsanitizer=address");
  assert.equal(calls[0].options.env.CARGO_BUILD_JOBS, "1");
  assert.equal(calls[0].options.env.CARGO_INCREMENTAL, "0");
  assert.equal(calls[0].options.env.CARGO_PROFILE_TEST_DEBUG, "0");
  assert.equal(calls[0].options.shell, false);
  const error = new Error("Cargo unavailable");
  assert.throws(
    () => runDevCargo([], { spawn: () => ({ error }) }),
    (caught) => caught === error,
  );
  assert.equal(runDevCargo([], { spawn: () => ({ status: null }) }), 1);
});

void test("a stalled Rust test binary fails the gate by name and stops the run", () => {
  const calls = [];
  const errors = [];
  const originalError = console.error;
  console.error = (message) => errors.push(message);
  let status;
  try {
    status = runRustChecks({
      spawn: (command, args, options) => {
        calls.push(args);
        if (args.includes("--doc")) {
          return {
            error: Object.assign(new Error("spawnSync cargo ETIMEDOUT"), { code: "ETIMEDOUT" }),
          };
        }
        return fakeCargo()(command, args, options);
      },
    });
  } finally {
    console.error = originalError;
  }
  assert.equal(status, 124);
  assert.match(errors.join("\n"), /test binary --doc stalled/u);
  assert.equal(
    calls.some((args) => args.includes("contract")),
    false,
    "no binary runs after the stall",
  );
});

void test("selects one cargo invocation per workspace test binary", () => {
  assert.deepEqual(
    workspaceTestBinaries({
      packages: [
        {
          name: "mixed",
          targets: [
            { kind: ["rlib"], name: "mixed", test: true, doctest: true },
            { kind: ["bin"], name: "tool", test: true, doctest: false },
            { kind: ["bin"], name: "untested", test: false, doctest: false },
            { kind: ["example"], name: "demo", test: false, doctest: false },
            { kind: ["test"], name: "it", test: true, doctest: false },
          ],
        },
        {
          name: "cdylib-only",
          targets: [{ kind: ["cdylib"], name: "c", test: false, doctest: false }],
        },
      ],
    }),
    [
      { pkg: "mixed", label: "lib", select: ["--lib"] },
      { pkg: "mixed", label: "doc-tests", select: ["--doc"] },
      { pkg: "mixed", label: "tool", select: ["--bin", "tool"] },
      { pkg: "mixed", label: "it", select: ["--test", "it"] },
    ],
  );
});
