import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import {
  appendFileSync,
  chmodSync,
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  rmSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import { pathToFileURL } from "node:url";
import { writeTrustedRustupFixture } from "./release-check-fixture.mjs";
import {
  assertPinnedProducerCommands,
  pinnedReleaseToolchainIdentity,
  resolvePinnedReleaseToolchain,
  snapshotPinnedReleaseToolchain,
  verifyPinnedReleaseToolchain,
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

void test(
  "uses an immutable producer snapshot across a controlled installed-toolchain replacement",
  {
    skip: process.platform === "win32",
  },
  () => {
    const fixture = mkdtempSync(join(tmpdir(), "sytui-native-producer-race-"));
    let snapshot;
    try {
      cpSync(join(ROOT, "rust-toolchain.toml"), join(fixture, "rust-toolchain.toml"));
      cpSync(join(ROOT, "release-toolchain.json"), join(fixture, "release-toolchain.json"));
      const installed = writeTrustedRustupFixture(fixture);
      snapshot = snapshotPinnedReleaseToolchain(
        resolvePinnedReleaseToolchain(fixture, installed.target),
      );
      const marker = join(fixture, "replacement-ran");
      writeFileSync(
        installed.cargo,
        `#!${process.execPath}\nimport { writeFileSync } from "node:fs"; writeFileSync(${JSON.stringify(marker)}, "ran");\n`,
      );
      chmodSync(installed.cargo, 0o755);
      appendFileSync(installed.rustc, "changed\n");
      appendFileSync(installed.components.sysroot, "changed\n");

      assert.deepEqual(
        verifyPinnedReleaseToolchain(snapshot, { PATH: snapshot.binDirectory }),
        pinnedReleaseToolchainIdentity(fixture, installed.target),
      );
      assert.equal(existsSync(marker), false);
      assert.equal(lstatSync(snapshot.cargo).mode & 0o222, 0);
      assert.equal(lstatSync(snapshot.toolchainDirectory).mode & 0o222, 0);
    } finally {
      snapshot?.cleanup();
      rmSync(fixture, { force: true, recursive: true });
    }
  },
);

void test("authenticates a clean runner toolchain independently of process locale", () => {
  const fixture = mkdtempSync(join(tmpdir(), "sytui-native-producer-locale-"));
  try {
    cpSync(join(ROOT, "rust-toolchain.toml"), join(fixture, "rust-toolchain.toml"));
    cpSync(join(ROOT, "release-toolchain.json"), join(fixture, "release-toolchain.json"));
    const installed = writeTrustedRustupFixture(fixture);
    const moduleUrl = pathToFileURL(join(ROOT, "scripts/release-toolchain.mjs")).href;
    const program = `import { resolvePinnedReleaseToolchain } from ${JSON.stringify(moduleUrl)}; resolvePinnedReleaseToolchain(${JSON.stringify(fixture)}, ${JSON.stringify(installed.target)});`;
    for (const locale of ["C", "tr_TR.UTF-8"]) {
      const result = spawnSync(process.execPath, ["--input-type=module", "-e", program], {
        env: { ...process.env, LANG: locale, LC_ALL: locale },
        encoding: "utf8",
      });
      assert.equal(result.status, 0, `${locale}: ${result.stderr}`);
    }
  } finally {
    rmSync(fixture, { force: true, recursive: true });
  }
});

void test("installs authenticated producer trees in every native-building CI job", () => {
  const workflow = readFileSync(join(ROOT, ".github/workflows/ci.yml"), "utf8");
  for (const [job, toolchain] of [
    ["check", "1.85.0-x86_64-unknown-linux-gnu"],
    ["cross-language-conformance", "1.85.0-x86_64-unknown-linux-gnu"],
    ["native-artifacts", "1.85.0-${{ matrix.target }}"],
    ["native-artifact-aggregate", "1.85.0-x86_64-unknown-linux-gnu"],
  ]) {
    const block = new RegExp(`\\n  ${job}:\\n([\\s\\S]*?)(?=\\n  [a-z][a-z-]+:\\n|$)`, "u").exec(
      workflow,
    )?.[1];
    assert.ok(block, job);
    assert.equal(block.includes(`toolchain: ${toolchain}`), true, job);
    assert.match(block, /components: rustfmt, clippy/u, job);
  }
  assert.match(
    workflow,
    /rustup toolchain install "1\.85\.0-\$\{\{ matrix\.target \}\}"[^\n]+--force-non-host/u,
  );
});

void test("ships every pinned producer identity in the native provenance schema", () => {
  const schema = JSON.parse(
    readFileSync(join(ROOT, "packages/sytui-host-node/native-provenance-schema.json"), "utf8"),
  );
  assert.deepEqual(
    schema.producerToolchains,
    Object.fromEntries(
      Object.keys(schema.producerToolchains).map((target) => [
        target,
        pinnedReleaseToolchainIdentity(ROOT, target),
      ]),
    ),
  );
});
