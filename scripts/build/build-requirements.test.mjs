import assert from "node:assert/strict";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { assertBuildRequirements, missingBuildRequirements } from "./build-requirements.mjs";

function machine(context) {
  const root = mkdtempSync(join(tmpdir(), "sytui-requirements-"));
  context.after(() => rmSync(root, { recursive: true, force: true }));
  writeFileSync(join(root, "rust-toolchain.toml"), '[toolchain]\nchannel = "1.100.1"\n');
  mkdirSync(join(root, "bin"));
  return {
    root,
    platform: "linux",
    target: "x86_64-unknown-linux-gnu",
    env: { HOME: root, PATH: join(root, "bin") },
  };
}

function executable(path) {
  mkdirSync(join(path, ".."), { recursive: true });
  writeFileSync(path, "#!/bin/sh\n");
  chmodSync(path, 0o755);
}

void test("one message names every missing requirement and where to read about it", (context) => {
  assert.throws(
    () => assertBuildRequirements(machine(context)),
    ({ message }) => {
      for (const needed of [
        "Rust 1.100.1",
        "g++",
        "python3",
        "make",
        "pnpm run toolchain:gnu",
        "SYTUI_GNU_MACHINE=x86_64-redhat-linux",
        "CONTRIBUTING.md",
      ]) {
        assert.ok(message.includes(needed), needed);
      }
      return true;
    },
  );
});

void test("a machine with everything reports nothing", (context) => {
  const options = machine(context);
  const { root, env } = options;
  for (const name of ["g++", "python3", "make"]) executable(join(root, "bin", name));
  executable(join(root, ".rustup/toolchains/1.100.1-x86_64-unknown-linux-gnu/bin/rustc"));
  executable(join(root, "gnu/usr/bin/gcc"));
  env.SYTUI_GNU_TOOLCHAIN_ROOT = join(root, "gnu");
  env.SYTUI_GNU_MACHINE = "x86_64-redhat-linux";
  assert.deepEqual(missingBuildRequirements(options), []);
});
