import assert from "node:assert/strict";
import {
  appendFileSync,
  chmodSync,
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import { writeTrustedRustupFixture } from "./release-check-fixture.mjs";
import {
  assertPinnedProducerCommands,
  pinnedReleaseToolchainIdentity,
  resolvePinnedReleaseToolchain,
} from "./release-toolchain.mjs";

const ROOT = resolve(import.meta.dirname, "..");

void test("rejects substituted native producer commands and changed pinned toolchain components", () => {
  const fixture = mkdtempSync(join(tmpdir(), "sytui-native-producer-"));
  const fakeBin = join(fixture, "fake-bin");
  const marker = join(fixture, "substituted-producer-ran");
  try {
    cpSync(join(ROOT, "rust-toolchain.toml"), join(fixture, "rust-toolchain.toml"));
    cpSync(join(ROOT, "release-toolchain.json"), join(fixture, "release-toolchain.json"));
    const installed = writeTrustedRustupFixture(fixture);
    const toolchain = resolvePinnedReleaseToolchain(fixture, installed.target);
    assert.deepEqual(toolchain.identity, pinnedReleaseToolchainIdentity(fixture, installed.target));
    mkdirSync(fakeBin);
    for (const command of ["cargo", "rustc"]) {
      const path = join(fakeBin, `${command}${process.platform === "win32" ? ".cmd" : ""}`);
      writeFileSync(
        path,
        process.platform === "win32"
          ? `@echo substituted> ${JSON.stringify(marker)}\r\n`
          : `#!/bin/sh\nprintf substituted > ${JSON.stringify(marker)}\n`,
      );
      if (process.platform !== "win32") chmodSync(path, 0o755);
    }
    assert.throws(
      () => assertPinnedProducerCommands(toolchain, { PATH: fakeBin, PATHEXT: ".CMD" }),
      /native producer cargo command is not pinned/u,
    );
    assert.equal(existsSync(marker), false);

    appendFileSync(installed.components.sysroot, "changed\n");
    assert.throws(
      () => resolvePinnedReleaseToolchain(fixture, installed.target),
      /toolchain tree digest is not trusted/u,
    );
  } finally {
    rmSync(fixture, { force: true, recursive: true });
  }
});
