import assert from "node:assert/strict";
import { test } from "node:test";
import { runRustChecks } from "./check-rust.mjs";
import * as lineBreakTableTests from "./generate-linebreak-tables.test.mjs";

void lineBreakTableTests;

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
      spawn: (actualCommand, args, options) => {
        calls.push({ actualCommand, args, options });
        return { status: 0 };
      },
    });

    assert.equal(status, 0);
    assert.deepEqual(
      calls.map(({ actualCommand, args }) => [actualCommand, args]),
      [
        [command, ["fmt", "--all", "--", "--check"]],
        [command, ["check", "--workspace", "--all-targets", "--all-features", "--locked"]],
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
            "clippy::all",
          ],
        ],
        [command, ["test", "--workspace", "--all-features", "--locked"]],
        [command, ["metadata", "--no-deps", "--format-version", "1", "--locked"]],
      ],
    );
    assert.equal(calls[0].options.env.PATH, environment.PATH);
    assert.equal(calls[0].options.env.CARGO_BUILD_JOBS, "1");
    assert.equal(calls[0].options.env.CARGO_INCREMENTAL, "0");
    assert.equal(calls[1].options.env.RUSTFLAGS, "-D warnings");
    assert.equal(environment.RUSTFLAGS, "inherited");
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
